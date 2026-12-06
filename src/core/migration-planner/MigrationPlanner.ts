import semver from "semver";
import { isInScope } from "../project-discovery/packageOwnership";
import { planConfigurationChanges } from "../../configuration/configurationChanges";
import { assessDependencies } from "../../dependency/compatibility/assessDependencies";
import {
  PLAN_AREAS,
  type ComponentChange,
  type Finding,
  type FindingStatus,
  type ManualCodeTask,
  type MigrationPlan,
  type MigrationStage,
  type MigrationStrategy,
  type PlanArea,
  type PlannedCodeChange,
  type PlanningState,
  type PlanSummary,
} from "../../models/migrationPlan";
import type { MigrationRule, RuleLevel } from "../../models/migrationRule";
import type { NodeVersion } from "../../models/nodeVersion";
import { detectInProject } from "../../rules/matcher/projectDetectors";
import { hasReached } from "../../rules/matcher/versionWindow";
import type { RuleRegistry } from "../../rules/registry/RuleRegistry";
import type { SourceAnalysis } from "../../models/sourceAnalysis";
import { byText, unique } from "../../utils/guards";
import type {
  MigrationPlanner,
  PlanRequest,
  ReleaseCatalog,
  ReleaseComponents,
  ReleaseLine,
} from "../contracts";
import { parseNodeVersion, releaseLineId } from "../version-management/nodeVersionParser";
import type { TargetAssessor } from "../version-management/TargetAssessor";
import { comparePlans } from "./comparePlans";
import { planValidation } from "./validationRequirements";

const STATUS_ORDER: Readonly<Record<FindingStatus, number>> = {
  affected: 0,
  review: 1,
  "not-checked": 2,
  "not-found": 3,
};

interface Stop {
  readonly version: NodeVersion;
  readonly release: string;
}

/** Builds direct and sequential plans from the release catalog and the rule registry. */
export class RuleBasedMigrationPlanner implements MigrationPlanner {
  private readonly catalog: ReleaseCatalog;

  public constructor(
    private readonly registry: RuleRegistry,
    private readonly assessor: TargetAssessor,
  ) {
    this.catalog = assessor.catalog;
  }

  public plan(request: PlanRequest): PlanningState {
    const { source, target } = request;
    if (!target) {
      return { status: "unavailable", reason: "Select a target version to create a plan." };
    }
    if (!source) {
      return { status: "unavailable", reason: "Set the source version to create a plan." };
    }
    if (source.text === target.text) {
      return { status: "unavailable", reason: "The source and target versions are the same." };
    }
    // An imprecise version can mean many releases. Comparing the earliest source with
    // the latest target prefers listing a change too many over missing one.
    const start = { version: source, release: this.resolve(source, "earliest") };
    const end = { version: target, release: this.resolve(target, "latest") };
    if (semver.gte(start.release, end.release)) {
      return {
        status: "unavailable",
        reason: "The target is older than the source. CIMP plans upgrades only, because its rules describe changes in that direction.",
      };
    }

    const direct = this.build("direct", [start, end], request);
    const sequential = this.build("sequential", this.stopsWithFixes([start, ...this.intermediateStops(start, end), end], request), request);
    return {
      status: "ready",
      selected: request.strategy,
      plans: { direct, sequential },
      comparison: comparePlans(direct, sequential),
    };
  }

  /** Every LTS line between source and target, at its latest known release. */
  private intermediateStops(start: Stop, end: Stop): Stop[] {
    const targetLine = releaseLineId(end.version);
    return this.catalog.linesBetween(start.version, end.version).flatMap((line) => {
      const release = line.releases.at(-1);
      const version = parseNodeVersion(line.id);
      return line.id !== targetLine && line.lts !== undefined && release !== undefined && version
        ? [{ version, release }]
        : [];
    });
  }

  /**
   * A stop where nothing needs fixing is no reason to stop: the project goes on to the next
   * version that needs a fix, or to the target.
   */
  private stopsWithFixes(stops: readonly Stop[], request: PlanRequest): Stop[] {
    const scope = PLAN_AREAS.filter((area) => request.scope.includes(area));
    const kept = [...stops];
    let index = 1;
    const held = request.firstStop === undefined ? -1 : kept.findIndex(({ version }) => version.text === request.firstStop?.text);
    if (held > 0) {
      // The fixes of this step are done already, so the stops before it must not come back.
      kept.splice(1, held - 1);
      index = 2;
    }
    while (index < kept.length - 1) {
      const { findings } = this.buildStage(kept[index - 1] as Stop, kept[index] as Stop, scope, request);
      if (findings.some(({ status }) => status === "affected" || status === "review")) {
        index += 1;
      } else {
        kept.splice(index, 1);
      }
    }
    return kept;
  }

  private build(strategy: MigrationStrategy, stops: readonly Stop[], request: PlanRequest): MigrationPlan {
    const scope = PLAN_AREAS.filter((area) => request.scope.includes(area));
    const [first] = stops;
    const last = stops.at(-1);
    if (!first || !last) {
      throw new Error("A plan needs a source and a target.");
    }
    const planCode = createCodePlanner(request.sourceCode, first.release);
    const stages = stops.slice(1).map((to, index): MigrationStage => {
      const stage = this.buildStage(stops[index] as Stop, to, scope, request);
      return { ...stage, ...planCode(stage.findings, to.release) };
    });
    const findings = stages.flatMap((stage) => stage.findings);
    const { skippedFiles } = request.sourceCode;
    const gaps = [
      ...this.knowledgeGaps(first, last, scope),
      ...(request.metadata.truncated
        ? ["The workspace scan was incomplete, so some source files were not analyzed. The discovery report says why."]
        : []),
      ...(request.metadata.samplePackageSources > 0
        ? [
            `${request.metadata.samplePackageSources} source files belong to packages in test, fixture, example or template folders. They were not analyzed and will not be changed.`,
          ]
        : []),
      ...olderPackages(request, first.version),
      ...(skippedFiles.length > 0
        ? [`Source files that could not be analyzed: ${skippedFiles.length}. The discovery report lists them.`]
        : []),
    ];
    const summary = summarize(stages);
    return {
      strategy,
      source: first.version,
      target: last.version,
      scope,
      stages,
      summary,
      affectedFiles: unique([
        ...findings.flatMap((finding) => finding.evidence.flatMap((item) => item.file ?? [])),
        ...stages.flatMap((stage) => stage.configurationChanges.map((change) => change.file)),
      ]).sort(byText),
      risk: overallRisk(findings, summary),
      risks: describeRisks(stages, summary),
      assumptions: describeAssumptions(first, last),
      knowledgeGaps: gaps,
    };
  }

  private buildStage(
    from: Stop,
    to: Stop,
    scope: readonly PlanArea[],
    request: PlanRequest,
  ): Omit<MigrationStage, "codeChanges" | "manualCodeTasks"> {
    const { metadata, evidence, localRuntimes, sourceCode } = request;
    const match = this.registry.match(from.release, to.release);
    const order = new Map(match.rules.map((rule, index) => [rule.id, index]));
    const findings = match.rules
      .map(
        (rule): Finding => ({
          rule,
          area: areaOf(rule),
          ...detectInProject(rule.detection, metadata, {
            rules: this.registry.sourceRulesFor(rule.id),
            analysis: sourceCode,
          }),
          solutions: this.registry.solutionsFor(rule.id),
        }),
      )
      .filter((finding) => scope.includes(finding.area))
      // Registry order already puts requirements first, so it decides within a status.
      .sort(
        (left, right) =>
          STATUS_ORDER[left.status] - STATUS_ORDER[right.status] ||
          (order.get(left.rule.id) ?? 0) - (order.get(right.rule.id) ?? 0),
      );
    const crossed = this.catalog.linesBetween(from.version, to.version).map((line) => line.id);
    const assessment = this.assessor.assess(to.version, from.version, localRuntimes);

    return {
      from: from.version,
      to: to.version,
      comparedFrom: from.release,
      comparedTo: to.release,
      releaseLines: crossed.length > 0 ? crossed : [releaseLineId(to.version) ?? to.version.text],
      lifecycle: assessment.lifecycleDetail,
      components: componentChanges(
        componentsOf(this.catalog.lineOf(from.version), from.release),
        componentsOf(this.catalog.lineOf(to.version), to.release),
      ),
      findings,
      configurationChanges: scope.includes("configuration")
        ? planConfigurationChanges(
            evidence.filter(
              (item) =>
                item.file === undefined || isInScope(item.file, metadata.analyzedPackages, metadata.packageDirectories),
            ),
            to.version,
            to.release,
          )
        : [],
      ...(scope.includes("dependencies")
        ? { dependencies: assessDependencies(metadata.dependencies, from.release, to.release) }
        : {}),
      validation: planValidation(metadata, to.version, assessment.localRuntimes, findings),
      ruleConflicts: match.conflicts.map(
        ([left, right]) => `"${left.title}" conflicts with "${right.title}". Decide which one to follow.`,
      ),
      localRuntimes: assessment.localRuntimes,
    };
  }

  private resolve(version: NodeVersion, bound: "earliest" | "latest"): string {
    if (version.precision === "patch") {
      return version.text;
    }
    const releases = (this.catalog.lineOf(version)?.releases ?? []).filter((release) =>
      semver.satisfies(release, version.range),
    );
    return (
      (bound === "earliest" ? releases[0] : releases.at(-1)) ?? `${version.major}.${version.minor ?? 0}.0`
    );
  }

  /** States what is unknown for the crossed releases, per knowledge area. */
  private knowledgeGaps(start: Stop, end: Stop, scope: readonly PlanArea[]): string[] {
    const gaps: string[] = [];
    const lines = this.catalog.linesBetween(start.version, end.version);
    const newest = this.catalog.lines.at(-1);
    if (newest && end.version.major > Number(newest.id)) {
      gaps.push(`Release lines after ${newest.id} are not in the bundled catalog, so nothing is known about them.`);
    }
    const unreleased = lines.filter((line) => line.releases.length === 0).map((line) => line.id);
    if (unreleased.length > 0) {
      gaps.push(`Node.js ${unreleased.join(", ")} had no stable release when the knowledge was collected.`);
    }
    const published = this.catalog.lineOf(end.version)?.releases ?? [];
    const newestKnown = published.at(-1);
    if (newestKnown !== undefined && semver.gt(end.release, newestKnown)) {
      gaps.push(`Node.js ${end.release} is newer than the last release CIMP knows (${newestKnown}).`);
    }

    const checked = lines.length > 0 ? lines : [this.catalog.lineOf(end.version)].flatMap((line) => line ?? []);
    // Several packs can describe one area, each for other release lines.
    for (const area of unique(this.registry.packs.map((pack) => pack.coverage.area))) {
      const packs = this.registry.packs
        .filter((pack) => pack.coverage.area === area)
        .map(({ coverage }) => ({
          coverage,
          covered: new Set(this.linesInRange(coverage.fromLine, coverage.toLine).map((line) => line.id)),
        }));
      const missing = checked
        .filter((line) => line.releases.length > 0 && !packs.some(({ covered }) => covered.has(line.id)))
        .map((line) => line.id);
      if (missing.length > 0) {
        gaps.push(`There is no ${area} knowledge for Node.js ${missing.join(", ")}.`);
      }
      for (const { coverage, covered } of packs) {
        if (coverage.completeness === "curated" && checked.some((line) => covered.has(line.id))) {
          gaps.push(`Knowledge of ${area} is partial. ${coverage.note}`);
        }
      }
    }
    if (scope.length < PLAN_AREAS.length) {
      gaps.push(`Left out by your scope selection: ${PLAN_AREAS.filter((area) => !scope.includes(area)).join(", ")}.`);
    }
    return unique(gaps);
  }

  private linesInRange(from: string, to: string): readonly ReleaseLine[] {
    const ids = this.catalog.lines.map((line) => line.id);
    const start = ids.indexOf(from);
    const end = ids.indexOf(to);
    // A pack can be newer or older than the catalog; unknown bounds cover nothing.
    return start === -1 || end === -1 ? [] : this.catalog.lines.slice(start, end + 1);
  }
}

/** Assigns each code change and manual task to the first stage that needs it. */
function createCodePlanner(
  sourceCode: SourceAnalysis,
  sourceRelease: string,
): (findings: readonly Finding[], stageRelease: string) => Pick<MigrationStage, "codeChanges" | "manualCodeTasks"> {
  const changes = new Map(sourceCode.changes.map((change) => [change.id, change]));
  const planned = new Set<string>();
  let firstStop: string | undefined;
  return (findings, stageRelease) => {
    firstStop ??= stageRelease;
    const codeChanges: PlannedCodeChange[] = [];
    const manualCodeTasks: ManualCodeTask[] = [];
    for (const usage of findings.flatMap((finding) => finding.usages ?? [])) {
      const { file, line, column, api, sourceRuleId, changeId, manualReason = "" } = usage;
      const change = changeId === undefined ? undefined : changes.get(changeId);
      const key = change?.id ?? `${sourceRuleId}:${file}:${line}:${column}`;
      if (planned.has(key)) {
        continue;
      }
      if (change && hasReached(stageRelease, change.availableSince)) {
        planned.add(key);
        codeChanges.push({
          changeId: change.id,
          worksOnSource: hasReached(sourceRelease, change.availableSince),
          worksAtFirstStop: hasReached(firstStop, change.availableSince),
        });
      } else if (!change) {
        planned.add(key);
        manualCodeTasks.push({ file, line, api, reason: manualReason });
      }
      // Otherwise the replacement does not exist at this stop yet. A later stage can use it.
    }
    return { codeChanges, manualCodeTasks };
  };
}

export function areaOf(rule: MigrationRule): PlanArea {
  switch (rule.detection.kind) {
    case "runtime-flag":
    case "node-command":
    case "package-exports":
      return "configuration";
    case "dependency":
    case "native-addon":
    case "old-npm-lockfile":
      return "dependencies";
    default:
      return rule.category === "toolchain" ? "dependencies" : "runtime";
  }
}

function componentsOf(line: ReleaseLine | undefined, release: string): ReleaseComponents | undefined {
  return line?.components.filter((entry) => semver.lte(entry.since, release)).at(-1);
}

function componentChanges(
  before: ReleaseComponents | undefined,
  after: ReleaseComponents | undefined,
): ComponentChange[] {
  if (!before || !after) {
    return [];
  }
  return (
    [
      ["V8", before.v8, after.v8],
      ["OpenSSL", before.openssl, after.openssl],
      ["Native addon ABI", before.abi, after.abi],
      ["Bundled npm", before.npm, after.npm],
    ] as const
  )
    .filter(([, previous, next]) => previous !== next)
    .map(([name, previous, next]) => ({ name, from: previous, to: next }));
}

/** The plan starts at one version. A package that declares an older one can be affected by more. */
function olderPackages({ evidence, metadata }: PlanRequest, source: NodeVersion): string[] {
  const files = evidence.flatMap(({ file, role, spec, inScope }) =>
    file !== undefined &&
    !inScope &&
    role === "declaration" &&
    (spec.kind === "version" || spec.kind === "range") &&
    isInScope(file, metadata.analyzedPackages, metadata.packageDirectories) &&
    semver.gtr(`${source.major}.0.0`, spec.range)
      ? [file]
      : [],
  );
  return files.length === 0
    ? []
    : [
        `These files declare a version older than ${source.text}, and changes before ${source.text} are not in this plan: ${unique(files).join(", ")}. Set the source version to the oldest one to include them.`,
      ];
}

function summarize(stages: readonly MigrationStage[]): PlanSummary {
  // A rule or file can matter at several stops, so count each one once.
  const findings = new Map(stages.flatMap((stage) => stage.findings).map((finding) => [finding.rule.id, finding]));
  const all = [...findings.values()];
  const count = (status: FindingStatus): number => all.filter((finding) => finding.status === status).length;
  return {
    affected: count("affected"),
    review: count("review"),
    notChecked: count("not-checked"),
    notFound: count("not-found"),
    openBreaking: all.filter((finding) => finding.status !== "not-found" && finding.rule.severity === "breaking").length,
    codeChanges: stages.reduce((total, stage) => total + stage.codeChanges.length, 0),
    manualCodeTasks: stages.reduce((total, stage) => total + stage.manualCodeTasks.length, 0),
    configurationChanges: new Set(
      stages.flatMap((stage) => stage.configurationChanges.map((change) => `${change.file}#${change.location}`)),
    ).size,
    excludedDependencies: new Set(
      stages.flatMap((stage) =>
        (stage.dependencies?.excluded ?? []).map((dependency) => `${dependency.name}@${dependency.version}`),
      ),
    ).size,
  };
}

function overallRisk(findings: readonly Finding[], summary: PlanSummary): RuleLevel {
  const open = findings.filter((finding) => finding.status !== "not-found" && finding.rule.severity === "breaking");
  if (open.some((finding) => finding.status === "affected" && finding.rule.risk === "high")) {
    return "high";
  }
  return open.some((finding) => finding.rule.risk !== "low") || summary.excludedDependencies > 0 ? "medium" : "low";
}

function describeRisks(stages: readonly MigrationStage[], summary: PlanSummary): string[] {
  const risks: string[] = [];
  if (summary.notChecked > 0) {
    risks.push(
      `Changes that CIMP cannot check in your source code: ${summary.notChecked}. Treat them as open until you have looked at them.`,
    );
  }
  if (summary.excludedDependencies > 0) {
    risks.push(`Installed packages whose declared range excludes a version on this path: ${summary.excludedDependencies}.`);
  }
  if (stages.some((stage) => stage.dependencies && (stage.dependencies.counts.unknown > 0 || !stage.dependencies.complete))) {
    risks.push("Some dependencies have no local evidence about the Node.js versions they support.");
  }
  const withoutRuntime = stages.filter((stage) => stage.localRuntimes.length === 0).map((stage) => stage.to.text);
  if (withoutRuntime.length > 0) {
    risks.push(`Node.js ${withoutRuntime.join(", ")} was not found on this machine, so it cannot be tested here.`);
  }
  const conflicts = stages.reduce((total, stage) => total + stage.ruleConflicts.length, 0);
  if (conflicts > 0) {
    risks.push(`Pairs of rules that give conflicting advice: ${conflicts}.`);
  }
  return risks;
}

function describeAssumptions(start: Stop, end: Stop): string[] {
  const assumptions: string[] = [];
  if (start.version.precision !== "patch") {
    assumptions.push(
      `The source ${start.version.text} is not exact, so its earliest release, ${start.release}, was compared. Set the exact version to shorten the plan.`,
    );
  }
  if (end.version.precision !== "patch") {
    assumptions.push(`The target ${end.version.text} is not exact, so ${end.release} was compared.`);
  }
  return assumptions;
}
