import * as vscode from "vscode";
import { writeReviewed } from "../core/handoff/TaskFolder";
import type { Logger } from "../core/contracts";
import type { MigrationSession } from "../core/migration-orchestrator/MigrationSession";
import { isRecord } from "../utils/guards";

/**
 * Closes entries that need a person's review, or opens them again. `input` is
 * `{ ruleIds, reopen? }`. The decision is kept in the team folder for the current stage.
 */
export async function markReviewed(session: MigrationSession, logger: Logger, input: unknown): Promise<void> {
  const state = session.state;
  if (!state || state.planning.status !== "ready") {
    void vscode.window.showInformationMessage("Select a source and a target version first.");
    return;
  }
  const ruleIds = isRecord(input) && Array.isArray(input.ruleIds) ? input.ruleIds.filter((id): id is string => typeof id === "string") : [];
  const reopen = isRecord(input) && input.reopen === true;
  const stage = state.planning.plans[state.planning.selected].stages[0];
  if (ruleIds.length === 0 || !stage) {
    return;
  }
  const folder = state.handoverFolder;
  if (folder === undefined) {
    const choice = await vscode.window.showInformationMessage(
      "CIMP keeps reviews in the team folder, so that the whole team sees them. Select that folder first.",
      "Select Team Folder",
    );
    if (choice) {
      await vscode.commands.executeCommand("cimp.selectTeamRulesFolder");
    }
    return;
  }
  // One entry is undone with one click, so only the bulk button asks.
  if (!reopen && ruleIds.length > 1) {
    const titles = new Map(stage.findings.map(({ rule }) => [rule.id, rule.title]));
    const choice = await vscode.window.showInformationMessage(
      `Mark ${ruleIds.length === 1 ? "1 entry" : `${ruleIds.length} entries`} as reviewed?`,
      {
        modal: true,
        detail: `They are closed for Node.js ${stage.from.text} to ${stage.to.text}, and Claude no longer gets them. You can open each one again.\n\n${ruleIds
          .slice(0, 12)
          .map((id) => `• ${titles.get(id) ?? id}`)
          .join("\n")}${ruleIds.length > 12 ? `\n… and ${ruleIds.length - 12} more` : ""}`,
      },
      "Mark as Reviewed",
    );
    if (choice !== "Mark as Reviewed") {
      return;
    }
  }
  try {
    await writeReviewed(folder, `Node.js ${stage.from.text} to ${stage.to.text}`, ruleIds, reopen);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unknown error";
    logger.log("error", "The review could not be saved", { reason });
    void vscode.window.showErrorMessage(`CIMP could not save the review in the team folder. ${reason}`);
    return;
  }
  logger.log("info", reopen ? "Entries opened again" : "Entries marked as reviewed", { count: ruleIds.length });
  await session.analyze(state.workspaceRoot);
}
