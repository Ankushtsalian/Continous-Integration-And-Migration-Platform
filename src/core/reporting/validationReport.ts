import type { ValidationResult, ValidationStatus } from "../../models/execution";
import type { MigrationSessionState } from "../../models/migration";
import { escapeMarkdown } from "./markdown";

export const STATUS_TEXT: Readonly<Record<ValidationStatus, string>> = {
  passed: "Passed",
  failed: "Failed",
  warning: "Warning",
  "not-available": "Not available",
  manual: "Manual verification required",
};

export function renderValidationReport({ validation }: Pick<MigrationSessionState, "validation">): string {
  if (!validation) {
    return "# CIMP validation report\n\nThe project has not been validated in its current state. Run **CIMP: Validate Project**.\n";
  }
  const { target, runtime, results, finishedAt } = validation;
  const count = (status: ValidationStatus): number => results.filter((item) => item.status === status).length;
  return `${[
    `# Validation report: Node.js ${target}`,
    "",
    `- **Finished:** ${finishedAt}`,
    `- **Target runtime:** ${runtime ? `Node.js ${runtime}, installed on this machine` : "not installed, so nothing was verified on it"}`,
    `- **Result:** ${(Object.keys(STATUS_TEXT) as ValidationStatus[]).map((status) => `${count(status)} ${STATUS_TEXT[status].toLowerCase()}`).join(", ")}`,
    "",
    "| Check | Result | Detail |",
    "| --- | --- | --- |",
    ...results.map(renderResult),
    "",
    "Passed checks do not prove that the application works on the target version. Do the manual checks too.",
  ].join("\n")}\n`;
}

function renderResult({ title, status, detail, command }: ValidationResult): string {
  const name = command === undefined ? title : `${title} (${command})`;
  return `| ${escapeMarkdown(name)} | ${STATUS_TEXT[status]} | ${escapeMarkdown(detail)} |`;
}
