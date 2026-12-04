import { COMPARISON_TEXT, STATUS_TEXT } from "../../core/reporting/validationReport";
import type { MigrationRun, ValidationReport, ValidationStatus } from "../../models/execution";
import { applicableChanges, type MigrationSessionState } from "../../models/migration";
import type { TreeNode } from "./treeNode";

const VALIDATION_ICONS: Readonly<Record<ValidationStatus, string>> = {
  passed: "pass",
  failed: "error",
  warning: "warning",
  "not-available": "circle-slash",
  manual: "person",
};

export function applyNodes(state: MigrationSessionState): TreeNode[] {
  const changes = applicableChanges(state);
  return changes.length === 0
    ? []
    : [
        {
          label: "Apply approved changes",
          description: `${changes.length} changes in ${new Set(changes.map(({ change }) => change.file)).size} files`,
          tooltip: "CIMP asks for confirmation and saves the original files before it changes anything.",
          icon: "run-all",
          command: "cimp.applyApprovedChanges",
        },
      ];
}

export function validationNodes(validation: ValidationReport | undefined): TreeNode[] {
  if (!validation) {
    return [];
  }
  const count = (status: ValidationStatus): number => validation.results.filter((item) => item.status === status).length;
  return [
    {
      label: `Validation: Node.js ${validation.target}`,
      description: `${count("passed")} passed, ${count("failed")} failed, ${count("warning")} warnings`,
      icon: "beaker",
      contextValue: "cimp.validation",
      expanded: true,
      children: validation.results.map(({ title, status, detail, comparison }) => ({
        label: title,
        description: `${STATUS_TEXT[status]}${comparison === undefined ? "" : ` (${COMPARISON_TEXT[comparison]})`}`,
        tooltip: detail,
        icon: VALIDATION_ICONS[status],
        command: "cimp.showValidationReport",
      })),
    },
  ];
}

export function historyNodes(runs: readonly MigrationRun[]): TreeNode[] {
  return runs.length === 0
    ? []
    : [{ label: "Migration history", description: String(runs.length), icon: "history", children: runs.map(runNode) }];
}

function runNode(run: MigrationRun): TreeNode {
  const restored = run.files.filter((file) => file.restored).length;
  const interrupted = run.status === "applying";
  const status = interrupted
    ? "interrupted"
    : run.status === "open"
      ? `${run.files.length} files changed until now`
      : run.status === "applied" && restored > 0
        ? `${restored} of ${run.files.length} files rolled back`
        : run.status.replace("-", " ");
  return {
    label: `${run.author ? "Claude: " : ""}Node.js ${run.source} to ${run.target}`,
    description: `${status}, ${new Date(run.createdAt).toLocaleString()}`,
    tooltip: run.events.map((event) => `${new Date(event.at).toLocaleString()}  ${event.message}`).join("\n"),
    icon: interrupted ? "warning" : run.status === "open" ? "sparkle" : run.status === "applied" ? "pass" : "discard",
    contextValue: interrupted ? "cimp.run.interrupted" : restored < run.files.length ? "cimp.run" : "cimp.run.restored",
    runId: run.id,
    ...(interrupted ? { command: "cimp.recoverMigration" } : {}),
    children: run.files.map((file) => ({
      label: file.path,
      ...(file.restored ? { description: "restored" } : {}),
      tooltip: run.author
        ? "Changed since the handover to Claude"
        : run.changes
            .filter((change) => change.file === file.path)
            .map((change) => `Line ${change.line}: ${change.title}`)
            .join("\n"),
      icon: "file-code",
      contextValue: file.restored ? "cimp.run.file.restored" : "cimp.run.file",
      command: "cimp.compareWithSnapshot",
      runId: run.id,
      runFile: file.path,
    })),
  };
}
