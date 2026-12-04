import { describeEvidenceUse } from "../../core/reporting/discoveryReport";
import { evidenceLabel } from "../../core/version-management/SourceVersionDetection";
import type { MigrationSessionState, TargetAssessment } from "../../models/migration";
import { changeNodes } from "./codeChangeTree";
import { applyNodes, historyNodes, validationNodes } from "./executionTree";
import { planNode } from "./planTree";
import type { TreeNode } from "./treeNode";

const DIRECTION_TEXT: Readonly<Record<TargetAssessment["direction"], string>> = {
  upgrade: "Upgrade",
  downgrade: "Downgrade",
  "same-version": "Source and target are the same",
  "same-line": "Same release line",
  "source-unknown": "Source version needed",
};

export function buildTree(state: MigrationSessionState): TreeNode[] {
  const { metadata, detection, localRuntimes } = state;
  const { files } = metadata;
  const warnings = [...metadata.warnings, ...detection.warnings, ...localRuntimes.warnings];
  return [
    sourceNode(state),
    targetNode(state.target),
    planNode(state.planning),
    ...changeNodes("Code changes", state.codeChanges),
    ...changeNodes("Configuration changes", state.configurationChanges),
    ...applyNodes(state),
    ...validationNodes(state.validation),
    ...historyNodes(state.runs),
    ...group(
      "Conflicts",
      detection.conflicts.map((conflict) => ({
        label: conflict.message,
        tooltip: conflict.message,
        icon: "warning",
      })),
      { icon: "warning", expanded: true },
    ),
    ...group(
      "Version evidence",
      detection.evidence.map((item) => ({
        label: item.spec.text || "(not set)",
        description: evidenceLabel(item),
        tooltip: `${item.location}\n${describeEvidenceUse(item)}`,
        icon: item.inScope && item.role === "declaration" ? "file-code" : "info",
        ...(item.file === undefined
          ? {}
          : { file: { path: item.file, ...(item.line === undefined ? {} : { line: item.line }) } }),
      })),
      { icon: "checklist", expanded: detection.status !== "detected" },
    ),
    ...group(
      "Runtimes on this machine",
      localRuntimes.runtimes.map((runtime) => ({
        label: runtime.version.text,
        description: runtime.origin,
        tooltip: runtime.executable,
      })),
      { icon: "server-process" },
    ),
    ...group(
      "Project",
      [
        { label: "Name", description: metadata.projectName },
        { label: "Analyzed packages", description: metadata.analyzedPackages.map((directory) => directory || "workspace root").join(", ") },
        { label: "Files seen", description: `${metadata.scannedFileCount}${metadata.truncated ? " (incomplete)" : ""}` },
        ...Object.entries(metadata.languages).map(([label, count]) => ({ label, description: `${count} files` })),
        { label: "Dependencies", description: String(metadata.packageManifest.dependencyCount) },
        ...group("Scripts", names(metadata.packageManifest.scripts)),
        ...group("Source folders", names(files.sourceDirectories)),
        ...group("Test folders", names(files.testDirectories)),
        ...group("Build folders", names(files.buildDirectories)),
        ...group("Lockfiles", fileNodes(files.lockfiles)),
      ],
      { icon: "package" },
    ),
    ...group(
      "Development tools",
      metadata.tools.map((tool) => ({
        label: tool.name,
        ...(tool.declaredRange === undefined ? {} : { description: tool.declaredRange }),
        tooltip: tool.evidence.join("\n"),
      })),
      { icon: "tools" },
    ),
    ...group(
      "Runtime flags",
      metadata.runtimeFlags.map((usage) => ({
        label: usage.flag,
        description: usage.locations.join(", "),
        tooltip: usage.locations.join("\n"),
      })),
      { icon: "terminal" },
    ),
    ...group(
      "Native dependencies",
      metadata.nativeDependencies.map((item) => ({
        label: item.name,
        description: [item.version, item.certainty].filter(Boolean).join(", "),
        tooltip: item.evidence,
      })),
      { icon: "circuit-board" },
    ),
    ...group(
      "Warnings",
      warnings.map((warning) => ({ label: warning, tooltip: warning, icon: "warning" })),
      { icon: "warning", expanded: true },
    ),
  ];
}

function sourceNode({ source, detection }: MigrationSessionState): TreeNode {
  const description =
    source.origin === "override"
      ? "set manually"
      : source.origin === "migration"
        ? "before the applied changes"
        : source.origin === "detected"
        ? `${detection.confidence} confidence`
        : detection.status === "conflict"
          ? "conflicting declarations"
          : detection.status === "range-only"
            ? "only a range is declared"
            : "no version declared";
  return {
    label: `Source: ${source.version ? `Node.js ${source.version.text}` : "not determined"}`,
    description,
    tooltip: detection.explanation,
    icon: source.version ? "debug-start" : "question",
    contextValue: source.origin === "override" || source.origin === "migration" ? "cimp.source.overridden" : "cimp.source",
    ...(source.version ? {} : { command: "cimp.overrideSourceVersion" }),
  };
}

function targetNode(target: TargetAssessment | undefined): TreeNode {
  if (!target) {
    return {
      label: "Target: not selected",
      description: "choose a version",
      icon: "target",
      contextValue: "cimp.target",
      command: "cimp.selectTargetVersion",
    };
  }
  const crossed = target.releaseLinesCrossed;
  return {
    label: `Target: Node.js ${target.version.text}`,
    description: target.lifecycleDetail,
    tooltip: target.lifecycleDetail,
    icon: "target",
    contextValue: "cimp.target",
    expanded: true,
    children: [
      {
        label: DIRECTION_TEXT[target.direction],
        ...(crossed.length > 0
          ? { description: `crosses ${crossed.length} release line${crossed.length === 1 ? "" : "s"}`, tooltip: crossed.join(", ") }
          : {}),
        icon: target.direction === "upgrade" ? "arrow-up" : "info",
      },
      ...(target.localRuntimes.length > 0
        ? [
            {
              label: "Available on this machine",
              description: target.localRuntimes.map((runtime) => runtime.version.text).join(", "),
              icon: "check",
            },
          ]
        : []),
      ...target.notices.map((notice) => ({ label: notice, tooltip: notice, icon: "info" })),
    ],
  };
}

function group(
  label: string,
  children: readonly TreeNode[],
  options: { icon?: string; expanded?: boolean } = {},
): TreeNode[] {
  return children.length === 0 ? [] : [{ label, description: String(children.length), children, ...options }];
}

function names(values: readonly string[]): TreeNode[] {
  return values.map((label) => ({ label }));
}

function fileNodes(paths: readonly string[]): TreeNode[] {
  return paths.map((path) => ({ label: path, file: { path } }));
}
