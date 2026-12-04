import type {
  ConfigurationChange,
  DependencyAssessment,
  Finding,
  FindingStatus,
  MigrationPlan,
  MigrationStage,
  PlanningState,
} from "../../models/migrationPlan";
import { escapeMarkdown, section } from "./markdown";

const MAX_LISTED_PACKAGES = 50;

const GROUPS: readonly { status: FindingStatus; title: string; introduction: string }[] = [
  { status: "affected", title: "Found in this project", introduction: "The project files show that these changes apply." },
  { status: "review", title: "Needs your review", introduction: "Project files cannot answer these." },
  {
    status: "not-checked",
    title: "Depends on your source code",
    introduction:
      "CIMP does not analyze source code yet, so it does not know whether your code uses these. Search for each one, breaking changes first.",
  },
];

export function renderMigrationPlan(planning: PlanningState): string {
  if (planning.status === "unavailable") {
    return `# CIMP migration plan\n\n${escapeMarkdown(planning.reason)}\n`;
  }
  const plan = planning.plans[planning.selected];
  const { summary } = plan;
  const lines = [
    `# Migration plan: Node.js ${plan.source.text} to ${plan.target.text}`,
    "",
    `**Strategy:** ${plan.strategy}${plan.stages.length > 1 ? ` in ${plan.stages.length} stages` : ""}. CIMP has not changed any file.`,
    "",
    "| Result | Count |",
    "| --- | --- |",
    `| Changes found in this project | ${summary.affected} |`,
    `| Changes that need your review | ${summary.review} |`,
    `| Changes that depend on your source code (not checked) | ${summary.notChecked} |`,
    `| Changes checked, with no use found | ${summary.notFound} |`,
    `| Open breaking changes | ${summary.openBreaking} |`,
    `| Configuration changes | ${summary.configurationChanges} |`,
    `| Packages that exclude a version on this path | ${summary.excludedDependencies} |`,
    "",
    `**Overall risk:** ${plan.risk}`,
  ];
  section(lines, "Risks", plan.risks.map(escapeMarkdown));
  section(lines, "What CIMP does not know", plan.knowledgeGaps.map(escapeMarkdown));
  section(lines, "Assumptions", plan.assumptions.map(escapeMarkdown));
  section(lines, "Affected files", plan.affectedFiles.map(escapeMarkdown));
  plan.stages.forEach((stage, index) => renderStage(lines, stage, plan.stages.length > 1 ? index + 1 : undefined));
  return `${lines.join("\n")}\n`;
}

export function renderPlanComparison(planning: PlanningState): string {
  if (planning.status === "unavailable") {
    return `# CIMP plan comparison\n\n${escapeMarkdown(planning.reason)}\n`;
  }
  const { plans, comparison } = planning;
  const { direct, sequential } = plans;
  const row = (title: string, value: (plan: MigrationPlan) => string | number): string =>
    `| ${title} | ${value(direct)} | ${value(sequential)} |`;
  const lines = [
    `# Direct or sequential: Node.js ${direct.source.text} to ${direct.target.text}`,
    "",
    "| | Direct | Sequential |",
    "| --- | --- | --- |",
    row("Path", (plan) => [plan.source.text, ...plan.stages.map((stage) => stage.to.text)].join(" → ")),
    row("Rounds of testing", (plan) => plan.stages.length),
    row("Found in this project", (plan) => plan.summary.affected),
    row("Needs review", (plan) => plan.summary.review),
    row("Depends on source code", (plan) => plan.summary.notChecked),
    row("Open breaking changes", (plan) => plan.summary.openBreaking),
    row("Configuration changes", (plan) => plan.summary.configurationChanges),
    row("Overall risk", (plan) => plan.risk),
  ];
  section(lines, "What this means", comparison.observations.map(escapeMarkdown));
  const titles = new Map(
    sequential.stages.flatMap((stage) =>
      stage.findings.map((finding) => [finding.rule.id, `${plain(finding.rule.title)} (stop ${stage.to.text})`] as const),
    ),
  );
  section(
    lines,
    "Changes that matter only at an intermediate stop",
    comparison.onlyInSequential.map((id) => escapeMarkdown(titles.get(id) ?? id)),
  );
  return `${lines.join("\n")}\n`;
}

function renderStage(lines: string[], stage: MigrationStage, position: number | undefined): void {
  const prefix = position === undefined ? "" : `Stage ${position}: `;
  lines.push(
    "",
    `## ${prefix}Node.js ${stage.from.text} to ${stage.to.text}`,
    "",
    `- **Support status of ${stage.to.text}:** ${escapeMarkdown(stage.lifecycle)}`,
    `- **Releases compared:** ${stage.comparedFrom} and ${stage.comparedTo}`,
    `- **Release lines analyzed:** ${stage.releaseLines.join(", ")}`,
    ...stage.components.map((component) => `- **${component.name}:** ${component.from} → ${component.to}`),
  );
  if (stage.ruleConflicts.length > 0) {
    subsection(lines, "Conflicting advice", stage.ruleConflicts.map(escapeMarkdown));
  }
  for (const { status, title, introduction } of GROUPS) {
    const findings = stage.findings.filter((finding) => finding.status === status);
    if (findings.length === 0) {
      continue;
    }
    lines.push("", `### ${title} (${findings.length})`, "", introduction);
    for (const severity of ["breaking", "warning", "info"] as const) {
      const group = findings.filter((finding) => finding.rule.severity === severity);
      if (group.length > 0) {
        const label = { breaking: "Breaking", warning: "Warnings", info: "For information" }[severity];
        lines.push("", `#### ${label} (${group.length})`, "", ...group.map(renderFinding));
      }
    }
  }
  const ruledOut = stage.findings.filter((finding) => finding.status === "not-found");
  if (ruledOut.length > 0) {
    subsection(
      lines,
      `Checked, no use found (${ruledOut.length})`,
      ruledOut.map(({ rule, explanation }) => `${escapeMarkdown(plain(rule.title))}. ${escapeMarkdown(explanation)}.`),
    );
  }
  subsection(lines, "Configuration changes", stage.configurationChanges.map(renderConfigurationChange));
  if (stage.dependencies) {
    renderDependencies(lines, stage.dependencies);
  }
  lines.push("", "### Validation", "", "| Check | Availability | Detail |", "| --- | --- | --- |");
  lines.push(
    ...stage.validation.map(
      (item) =>
        `| ${escapeMarkdown(item.title)} | ${item.availability.replace("-", " ")} | ${escapeMarkdown(item.detail)} |`,
    ),
  );
}

function renderFinding({ rule, status, evidence, explanation }: Finding): string {
  const releases = rule.effectiveIn.join(", ");
  const [reference] = rule.references;
  const parts = [
    `- **${escapeMarkdown(plain(rule.title))}** (since ${releases})`,
    `  ${escapeMarkdown(rule.description)}`,
    `  *What to do:* ${escapeMarkdown(rule.transformation.guidance)}`,
    ...(status === "affected" ? [`  *To undo:* ${escapeMarkdown(rule.rollback)}`] : []),
    evidence.length > 0
      ? `  *Evidence:* ${evidence.map((item) => escapeMarkdown(item.detail)).join("; ")}`
      : `  *${escapeMarkdown(explanation)}*`,
    `  *Risk:* ${rule.risk}. *Confidence:* ${rule.confidence}. [Source](${reference}) \`${rule.id}\``,
  ];
  return parts.join("  \n");
}

function renderConfigurationChange(change: ConfigurationChange): string {
  const where = `${change.file}${change.line === undefined ? "" : `:${change.line}`} (${change.location})`;
  const value = change.proposed === undefined ? change.current : `${change.current} → ${change.proposed}`;
  return `**${escapeMarkdown(where)}:** ${escapeMarkdown(value)}. ${escapeMarkdown(change.guidance)}`;
}

function renderDependencies(lines: string[], dependencies: DependencyAssessment): void {
  const { counts, excluded, unknownDirect } = dependencies;
  lines.push(
    "",
    "### Dependencies",
    "",
    `Based on ${escapeMarkdown(dependencies.evidenceSource)}${dependencies.complete ? "" : " (incomplete)"}. A range that allows the target is the author's statement, not a test result.`,
    "",
    `- **Exclude the target:** ${counts.excluded}`,
    `- **Allow the target:** ${counts.allowed}`,
    `- **Unknown:** ${counts.unknown}`,
  );
  if (excluded.length > 0) {
    lines.push("", "| Package | Supports | Note |", "| --- | --- | --- |");
    lines.push(
      ...excluded
        .slice(0, MAX_LISTED_PACKAGES)
        .map(
          (item) =>
            `| ${escapeMarkdown(`${item.name} ${item.version}`)} | ${escapeMarkdown(item.engines)} | ${[item.direct ? "direct dependency" : "indirect", item.alreadyExcluded ? "also excludes the source version" : ""].filter(Boolean).join(", ")} |`,
        ),
    );
    if (excluded.length > MAX_LISTED_PACKAGES) {
      lines.push("", `${excluded.length - MAX_LISTED_PACKAGES} more are not listed.`);
    }
  }
  if (unknownDirect.length > 0) {
    lines.push("", `Direct dependencies without evidence: ${unknownDirect.map(escapeMarkdown).join(", ")}`);
  }
}

/** Rule titles mark code with backticks, which would be shown escaped. */
function plain(title: string): string {
  return title.replaceAll("`", "");
}

function subsection(lines: string[], title: string, items: readonly string[]): void {
  lines.push("", `### ${title}`, "", ...(items.length > 0 ? items.map((item) => `- ${item}`) : ["None found."]));
}
