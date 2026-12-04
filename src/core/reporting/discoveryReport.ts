import type { MigrationSessionState } from "../../models/migration";
import type { VersionEvidence } from "../../models/versionEvidence";
import { escapeMarkdown, inline, section } from "./markdown";

/** Renders the current analysis as Markdown. Contains no file content or secret values. */
export function renderDiscoveryReport(state: MigrationSessionState): string {
  const { metadata, detection, source, target, localRuntimes, sourceCode } = state;
  const { files } = metadata;
  const lines: string[] = [
    `# CIMP discovery report: ${escapeMarkdown(metadata.projectName)}`,
    "",
    "This report describes what was found. It is not a compatibility assessment or a migration plan.",
    "",
    "## Node.js version",
    "",
    `- **Source:** ${source.version ? `${source.version.text} (${source.origin === "override" ? "set manually" : source.origin === "migration" ? "before the applied changes" : `detected, ${detection.confidence} confidence`})` : "not determined"}`,
    `- **Detection:** ${escapeMarkdown(detection.explanation)}`,
  ];
  if (target) {
    lines.push(
      `- **Target:** ${target.version.text} (${escapeMarkdown(target.lifecycleDetail)})`,
      `- **Direction:** ${target.direction.replace("-", " ")}`,
      `- **Release lines crossed:** ${source.version ? target.releaseLinesCrossed.join(", ") || "none" : "unknown until the source version is set"}`,
    );
    lines.push(...target.notices.map((notice) => `- ${escapeMarkdown(notice)}`));
  } else {
    lines.push("- **Target:** not selected");
  }

  section(lines, "Conflicts", detection.conflicts.map((conflict) => escapeMarkdown(conflict.message)));
  lines.push("", "## Version evidence", "");
  if (detection.evidence.length === 0) {
    lines.push("None found.");
  } else {
    lines.push("| Where | Declares | Use |", "| --- | --- | --- |");
    lines.push(
      ...detection.evidence.map(
        (item) =>
          `| ${escapeMarkdown(`${item.file ?? ""}${item.line === undefined ? "" : `:${item.line}`} ${item.location}`.trim())} | ${escapeMarkdown(item.spec.text || "(not set)")} | ${escapeMarkdown(describeEvidenceUse(item))} |`,
      ),
    );
  }
  section(
    lines,
    "Node.js runtimes on this machine",
    localRuntimes.runtimes.map((runtime) => `${runtime.version.text} (${runtime.origin})`),
  );

  lines.push(
    "",
    "## Project",
    "",
    `- **Analyzed packages:** ${inline(metadata.analyzedPackages.map((directory) => directory || "workspace root"))}`,
    `- **Files seen:** ${metadata.scannedFileCount}${metadata.truncated ? " (incomplete)" : ""}`,
    `- **Languages:** ${Object.entries(metadata.languages).map(([name, count]) => `${name} (${count})`).join(", ") || "no JavaScript or TypeScript files"}`,
    `- **Source files analyzed:** ${sourceCode.analyzedFiles}`,
    `- **Declared dependencies:** ${metadata.packageManifest.dependencyCount}`,
    `- **Scripts:** ${inline(metadata.packageManifest.scripts)}`,
    `- **Source folders:** ${inline(files.sourceDirectories)}`,
    `- **Test folders:** ${inline(files.testDirectories)}`,
    `- **Build folders:** ${inline(files.buildDirectories)}`,
    `- **Lockfiles:** ${inline(files.lockfiles)}`,
    `- **Package folders:** ${inline(metadata.packageDirectories.map((directory) => directory || "workspace root"))}`,
  );
  section(
    lines,
    "Source files that could not be analyzed",
    sourceCode.skippedFiles.map(({ file, reason }) => escapeMarkdown(`${file}: ${reason}`)),
  );
  section(
    lines,
    "Development tools",
    metadata.tools.map(
      (tool) =>
        `${tool.name}${tool.declaredRange === undefined ? "" : ` ${escapeMarkdown(tool.declaredRange)}`}: ${inline(tool.evidence)}`,
    ),
  );
  section(
    lines,
    "Node.js runtime flags",
    metadata.runtimeFlags.map((usage) => `${escapeMarkdown(usage.flag)}: ${inline(usage.locations)}`),
  );
  section(
    lines,
    "Native dependencies",
    metadata.nativeDependencies.map(
      (item) =>
        `${escapeMarkdown(item.name)}${item.version === undefined ? "" : ` ${escapeMarkdown(item.version)}`} (${item.certainty}): ${escapeMarkdown(item.evidence)}`,
    ),
  );
  section(lines, "Files excluded because they may hold secrets", files.excludedSecretFiles.map(escapeMarkdown));
  section(
    lines,
    "Warnings",
    [...metadata.warnings, ...detection.warnings, ...localRuntimes.warnings].map(escapeMarkdown),
  );
  return `${lines.join("\n")}\n`;
}

export function describeEvidenceUse(item: VersionEvidence): string {
  if (!item.inScope) {
    return "Not used: belongs to another package";
  }
  if (item.spec.kind === "floating" || item.spec.kind === "unresolved") {
    return `Not used: ${item.spec.reason}`;
  }
  return item.role === "hint" ? "Hint only" : "Used";
}
