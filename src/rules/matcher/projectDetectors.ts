import semver from "semver";
import type { FindingEvidence, FindingStatus } from "../../models/migrationPlan";
import type { RuleDetection } from "../../models/migrationRule";
import type { ProjectMetadata } from "../../models/projectMetadata";
import type { SourceAnalysis, SourceUsage } from "../../models/sourceAnalysis";
import type { SourceRule } from "../../models/sourceRule";

const MAX_LINKS = 5;

export interface DetectionResult {
  readonly status: FindingStatus;
  readonly evidence: readonly FindingEvidence[];
  readonly explanation: string;
  readonly usages?: readonly SourceUsage[];
}

/** What source analysis knows about one migration rule. */
export interface SourceEvidence {
  readonly rules: readonly SourceRule[];
  readonly analysis: SourceAnalysis;
}

type DetectorTable = {
  readonly [K in RuleDetection["kind"]]: (
    detection: Extract<RuleDetection, { kind: K }>,
    project: ProjectMetadata,
    source: SourceEvidence | undefined,
  ) => DetectionResult;
};

/** One detector per kind. Rules choose a kind, so new rules need no new code. */
const DETECTORS: DetectorTable = {
  "runtime-flag": ({ flags }, project) => {
    // Node.js treats underscores and dashes in option names as equal.
    const wanted = new Set(flags.map(normalizeFlag));
    const evidence = project.runtimeFlags
      .filter((usage) => wanted.has(normalizeFlag(usage.flag)))
      .flatMap((usage) =>
        usage.locations.map((location) => ({
          detail: `${usage.flag} in ${location}`,
          file: usage.files[usage.locations.indexOf(location)] ?? location,
        })),
      );
    return found(evidence, "package scripts and Dockerfiles were searched for this flag");
  },

  dependency: (detection, { dependencies }) => {
    const installed = dependencies.packages.filter((item) => item.name === detection.package);
    const evidence = installed
      .filter((item) => semver.satisfies(item.version, detection.versions))
      .map((item) => ({
        detail: `${item.name} ${item.version}`,
        ...fileOf(dependencies),
      }));
    if (evidence.length === 0 && !dependencies.versionsComplete) {
      return { status: "review", evidence, explanation: `Check the installed version of ${detection.package}` };
    }
    return found(evidence, `installed versions of ${detection.package} were checked`);
  },

  "native-addon": (_detection, { nativeDependencies, dependencies }) => {
    const evidence = nativeDependencies.map((item) => ({
      detail: `${item.name}${item.version === undefined ? "" : ` ${item.version}`} (${item.certainty})`,
      ...fileOf(dependencies),
    }));
    if (nativeDependencies.some((item) => item.certainty !== "possible")) {
      return { status: "affected", evidence, explanation: "Native addons were found" };
    }
    return evidence.length > 0 || !dependencies.complete
      ? { status: "review", evidence, explanation: "Check whether any dependency contains a native addon" }
      : found([], "the lockfile was checked for native addons");
  },

  "old-npm-lockfile": (_detection, { dependencies }) =>
    found(
      dependencies.oldNpmLockfiles.map((file) => ({ detail: `${file} was written by npm 6 or older`, file })),
      "npm lockfiles were checked for the old format",
    ),

  tool: ({ name }, project) => {
    const evidence = (project.tools.find((tool) => tool.name === name)?.evidence ?? []).map((detail) => ({ detail }));
    return found(evidence, `package scripts were checked for the ${name}`);
  },

  "project-file": ({ names }, project) => {
    const evidence = [...project.files.lockfiles, ...project.files.configurationFiles]
      .filter((file) => names.includes(file.slice(file.lastIndexOf("/") + 1)))
      .map((file) => ({ detail: file, file }));
    return found(evidence, `the project was checked for ${names.join(" and ")}`);
  },

  "node-command": ({ commands }, { nodeCommands }) => {
    if (!nodeCommands) {
      return { status: "not-checked", evidence: [], explanation: "Analyze the project again to check the commands of node" };
    }
    const evidence = nodeCommands
      .filter(({ command }) => commands.includes(command))
      .map(({ command, file, location }) => ({ detail: `node ${command} in ${location}`, file }));
    return found(evidence, `package scripts and Dockerfiles were searched for node ${commands.join(" and node ")}`);
  },

  "package-exports": (_detection, { exportFolderMappings }) => {
    if (!exportFolderMappings) {
      return { status: "not-checked", evidence: [], explanation: "Analyze the project again to check exports and imports of package.json" };
    }
    const evidence = exportFolderMappings.map(({ file, key }) => ({ detail: `"${key}" in ${file}`, file }));
    return found(evidence, "exports and imports of the analyzed package.json files were checked. Installed packages are not covered");
  },

  "source-code": ({ target }, project, source) => {
    const ids = new Set(source?.rules.map((rule) => rule.id));
    const usages = source?.analysis.usages.filter((usage) => ids.has(usage.sourceRuleId)) ?? [];
    if (usages.length > 0) {
      return {
        status: usages.some((usage) => usage.certainty === "certain") ? "affected" : "review",
        evidence: usages.map((usage) => ({
          detail: `${usage.api}${describeLinks(usage)} in ${usage.file}:${usage.line}`,
          file: usage.file,
          line: usage.line,
        })),
        explanation: "Found in the source code",
        usages,
      };
    }
    const sawEverything =
      !project.truncated && source?.analysis.skippedFiles.length === 0;
    if (sawEverything && source?.rules.some((rule) => rule.complete)) {
      return {
        status: "not-found",
        evidence: [],
        explanation: "No direct use found in the source code. Installed packages and computed names are not covered",
      };
    }
    return { status: "not-checked", evidence: [], explanation: `Search the source code for: ${target}` };
  },

  manual: ({ target }) => ({ status: "review", evidence: [], explanation: `Check: ${target}` }),
};

/** How an API gets from one file of the project to another. */
function describeLinks({ through, usedIn = [] }: SourceUsage): string {
  const more = usedIn.length > MAX_LINKS ? ` and ${usedIn.length - MAX_LINKS} more` : "";
  return `${through === undefined ? "" : ` from ${through}`}${usedIn.length === 0 ? "" : ` (exported, and used in ${usedIn.slice(0, MAX_LINKS).join(", ")}${more})`}`;
}

/** With several lockfiles, it is not known which one a package comes from. */
function fileOf({ files }: ProjectMetadata["dependencies"]): { file?: string } {
  const [file] = files;
  return file === undefined || files.length > 1 ? {} : { file };
}

export function detectInProject(
  detection: RuleDetection,
  project: ProjectMetadata,
  source?: SourceEvidence,
): DetectionResult {
  const detector = DETECTORS[detection.kind] as (
    detection: RuleDetection,
    project: ProjectMetadata,
    source: SourceEvidence | undefined,
  ) => DetectionResult;
  return detector(detection, project, source);
}

function found(evidence: readonly FindingEvidence[], checked: string): DetectionResult {
  return evidence.length > 0
    ? { status: "affected", evidence, explanation: "Found in this project" }
    : { status: "not-found", evidence, explanation: `No use found: ${checked}` };
}

function normalizeFlag(flag: string): string {
  return flag.replaceAll("_", "-");
}
