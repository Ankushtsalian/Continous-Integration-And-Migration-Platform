import * as vscode from "vscode";
import type { MigrationSession } from "../core/migration-orchestrator/MigrationSession";
import { applicableChanges, approvableChanges, reviewedChanges } from "../models/migration";
import type { CodeChange, ReviewedChange } from "../models/sourceAnalysis";
import { ChangePreviewProvider, changeIdsOf, previewUri } from "../providers/preview/ChangePreviewProvider";
import { isRecord } from "../utils/guards";

/** Shows one change as a diff. Both sides are read-only. */
export async function previewChange(session: MigrationSession, input: unknown): Promise<void> {
  const [item] = select(session, input);
  if (!item) {
    explainMissing();
    return;
  }
  const { change } = item;
  if (!(await canPreview(session, [change]))) {
    return;
  }
  await vscode.commands.executeCommand(
    "vscode.diff",
    previewUri([change], "original"),
    previewUri([change], "proposed"),
    `${change.title} (${change.file})`,
    { preview: true },
  );
}

/**
 * Shows the approved changes that Apply would write, one diff per file. In a sequential plan
 * those of a later step are left out, as Apply leaves them out.
 */
export async function previewApprovedChanges(session: MigrationSession): Promise<void> {
  const files = new Map<string, CodeChange[]>();
  const applicable = session.state ? applicableChanges(session.state) : [];
  for (const { change } of applicable) {
    files.set(change.file, [...(files.get(change.file) ?? []), change]);
  }
  if (files.size === 0) {
    const waiting = reviewed(session).some(({ decision }) => decision === "approved");
    void vscode.window.showInformationMessage(
      waiting ? "The approved changes wait for a later step of the sequential plan. Nothing is approved for this step yet." : "No change is approved yet.",
    );
    return;
  }
  const resources: [vscode.Uri, vscode.Uri, vscode.Uri][] = [];
  for (const changes of files.values()) {
    if (!(await canPreview(session, changes))) {
      return;
    }
    const proposed = previewUri(changes, "proposed");
    resources.push([proposed, previewUri(changes, "original"), proposed]);
  }
  await vscode.commands.executeCommand("vscode.changes", "CIMP: Approved Changes", resources);
}

export async function approveChanges(session: MigrationSession, input: unknown): Promise<void> {
  const items = select(session, input).filter((item) => item.decision !== "approved");
  if (items.length === 0) {
    explainMissing();
    return;
  }
  const highRisk = items.filter(({ change }) => change.risk === "high");
  const confirmed: string[] = [];
  for (const { change } of highRisk) {
    const choice = await vscode.window.showWarningMessage(
      `Approve this high-risk change? ${change.title} in ${change.file}, line ${change.line}.`,
      { modal: true, ...(change.note === undefined ? {} : { detail: change.note }) },
      "Approve",
    );
    if (choice === "Approve") {
      confirmed.push(change.id);
    }
  }
  const ids = items.map(({ change }) => change).filter(({ id, risk }) => risk !== "high" || confirmed.includes(id));
  if (ids.length > 0) {
    decide(session, ids, "approved", confirmed);
  }
}

export function rejectChanges(session: MigrationSession, input: unknown): void {
  decide(session, select(session, input).map(({ change }) => change), "rejected");
}

export function resetChanges(session: MigrationSession, input: unknown): void {
  decide(session, select(session, input).map(({ change }) => change), "pending");
}

/** Leaves rejected changes alone, and high-risk changes for individual approval. */
export async function approveAllChanges(session: MigrationSession): Promise<void> {
  // A change of a later stage of a sequential plan cannot be approved before that stage.
  const changes = approvableChanges(reviewed(session)).map(({ change }) => change);
  if (changes.length === 0) {
    void vscode.window.showInformationMessage("There is no low or medium risk change left to review in this stage.");
    return;
  }
  const files = new Set(changes.map((change) => change.file)).size;
  const choice = await vscode.window.showInformationMessage(
    `Approve ${changes.length} changes in ${files} files?`,
    { modal: true, detail: "Approving records your decision. Files change only when you apply the approved changes." },
    "Approve All",
  );
  if (choice) {
    decide(session, changes, "approved");
  }
}

function decide(
  session: MigrationSession,
  changes: readonly CodeChange[],
  decision: ReviewedChange["decision"],
  confirmedHighRisk: readonly string[] = [],
): void {
  if (changes.length === 0) {
    explainMissing();
    return;
  }
  session.decide(
    changes.map((change) => change.id),
    decision,
    confirmedHighRisk,
  );
}

/** Commands receive a tree node from the sidebar, or a document from the diff editor. */
function select(session: MigrationSession, input: unknown): ReviewedChange[] {
  let ids: readonly unknown[] = [];
  if (input instanceof vscode.Uri && input.scheme === ChangePreviewProvider.scheme) {
    ids = changeIdsOf(input);
  } else if (isRecord(input) && Array.isArray(input.changeIds)) {
    ids = input.changeIds;
  }
  return reviewed(session).filter(({ change }) => ids.includes(change.id));
}

async function canPreview(session: MigrationSession, changes: readonly CodeChange[]): Promise<boolean> {
  try {
    await session.previewChanges(changes.map((change) => change.id));
    return true;
  } catch (error) {
    if (!(error instanceof Error)) {
      throw error;
    }
    const choice = await vscode.window.showWarningMessage(`The preview is not available. ${error.message}`, "Refresh Analysis");
    if (choice) {
      await vscode.commands.executeCommand("cimp.refreshAnalysis");
    }
    return false;
  }
}

function reviewed(session: MigrationSession): readonly ReviewedChange[] {
  return session.state ? reviewedChanges(session.state) : [];
}

function explainMissing(): void {
  void vscode.window.showInformationMessage("This change is no longer part of the plan. Select one in the CIMP view.");
}
