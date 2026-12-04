import type { MigrationSessionState } from "../../models/migration";
import type { VersionEvidence } from "../../models/versionEvidence";

/** Renders the current analysis as Markdown. Contains no file content or secret values. */
export function renderDiscoveryReport(state: MigrationSessionState): string {
  const { metadata, detection, source, target, localRuntimes } = state;
  const { files } = metadata;
  const lines: string[] = [
    `# CIMP discovery report: ${escape(metadata.projectName)}`,
    "",
    "This report describes what was found. It is not a compatibility assessment or a migration plan.",
    "",
    "## Node.js version",
    "",
    `- **Source:** ${source.version ? `${source.version.text} (${source.origin === "override" ? "set manually" : `detected, ${detection.confidence} confidence`})` : "not determined"}`,
    `- **Detection:** ${escape(detection.explanation)}`,
  ];
  if (target) {
    lines.push(
      `- **Target:** ${target.version.text} (${escape(target.lifecycleDetail)})`,
      `- **Direction:** ${target.direction.replace("-", " ")}`,
      `- **Release lines crossed:** ${source.version ? target.releaseLinesCrossed.join(", ") || "none" : "unknown until the source version is set"}`,
    );
    lines.push(...target.notices.map((notice) => `- ${escape(notice)}`));
  } else {
    lines.push("- **Target:** not selected");
  }

  section(lines, "Conflicts", detection.conflicts.map((conflict) => escape(conflict.message)));
  lines.push("", "## Version evidence", "");
  if (detection.evidence.length === 0) {
    lines.push("None found.");
  } else {
    lines.push("| Where | Declares | Use |", "| --- | --- | --- |");
    lines.push(
      ...detection.evidence.map(
        (item) =>
          `| ${escape(`${item.file ?? ""}${item.line === undefined ? "" : `:${item.line}`} ${item.location}`.trim())} | ${escape(item.spec.text || "(not set)")} | ${escape(describeEvidenceUse(item))} |`,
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
    `- **Analyzed package:** ${escape(metadata.projectRoot || "workspace root")}`,
    `- **Files seen:** ${metadata.scannedFileCount}${metadata.truncated ? " (incomplete)" : ""}`,
    `- **Languages:** ${Object.entries(metadata.languages).map(([name, count]) => `${name} (${count})`).join(", ") || "no JavaScript or TypeScript files"}`,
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
    "Development tools",
    metadata.tools.map(
      (tool) =>
        `${tool.name}${tool.declaredRange === undefined ? "" : ` ${escape(tool.declaredRange)}`}: ${inline(tool.evidence)}`,
    ),
  );
  section(
    lines,
    "Node.js runtime flags",
    metadata.runtimeFlags.map((usage) => `${escape(usage.flag)}: ${inline(usage.locations)}`),
  );
  section(
    lines,
    "Native dependencies",
    metadata.nativeDependencies.map(
      (item) =>
        `${escape(item.name)}${item.version === undefined ? "" : ` ${escape(item.version)}`} (${item.certainty}): ${escape(item.evidence)}`,
    ),
  );
  section(lines, "Files excluded because they may hold secrets", files.excludedSecretFiles.map(escape));
  section(
    lines,
    "Warnings",
    [...metadata.warnings, ...detection.warnings, ...localRuntimes.warnings].map(escape),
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

function section(lines: string[], title: string, items: readonly string[]): void {
  lines.push("", `## ${title}`, "", ...(items.length > 0 ? items.map((item) => `- ${item}`) : ["None found."]));
}

function inline(values: readonly string[]): string {
  return values.length > 0 ? values.map(escape).join(", ") : "none";
}

/** Project-controlled text must not become links, images, HTML or table cells. */
function escape(text: string): string {
  return text.replace(/[\r\n]+/g, " ").replace(/[\\`*_[\]<>|!#&]/g, "\\$&");
}
