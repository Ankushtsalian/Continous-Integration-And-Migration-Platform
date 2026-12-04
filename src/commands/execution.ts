import * as vscode from "vscode";
import type { MigrationSession } from "../core/migration-orchestrator/MigrationSession";
import type { MigrationRun } from "../models/execution";
import { applicableChanges, fixableChanges, reviewedChanges } from "../models/migration";
import { snapshotUri } from "../providers/preview/SnapshotProvider";
import type { ReviewedChange } from "../models/sourceAnalysis";
import { isRecord } from "../utils/guards";

const VIEW = { viewId: "cimp.projectAnalysis" };

/** Asks once more with the exact extent, and then writes the approved changes. */
export async function applyApprovedChanges(session: MigrationSession): Promise<void> {
  const { state } = session;
  if (!state) {
    return;
  }
  const applicable = applicableChanges(state);
  const changes = applicable.map(({ change }) => change);
  const waiting = reviewedChanges(state).filter((item) => item.decision === "approved").length - changes.length;
  const waitingNote =
    waiting > 0
      ? `${waiting} approved ${waiting === 1 ? "change waits" : "changes wait"} for a later stage of the sequential plan. To apply everything at once, select the direct strategy.`
      : "";
  if (changes.length === 0) {
    void vscode.window.showInformationMessage(`There is no approved change to apply. ${waitingNote}`.trim());
    return;
  }
  const files = [...new Set(changes.map((change) => change.file))];
  if (!(await areSaved(state.workspaceRoot, files))) {
    return;
  }
  const choice = await vscode.window.showWarningMessage(
    `Apply ${changes.length} approved changes to ${files.length} files?`,
    {
      modal: true,
      detail: [
        files.slice(0, 15).join("\n") + (files.length > 15 ? `\nand ${files.length - 15} more` : ""),
        waitingNote,
        newVersionNote(session, applicable),
        "CIMP saves the original files outside the project first, so you can roll back.",
      ]
        .filter(Boolean)
        .join("\n\n"),
    },
    "Apply",
  );
  if (choice !== "Apply") {
    return;
  }
  await apply(session, changes.map((change) => change.id));
}

/** The developer confirmed exactly these changes, and the high-risk ones by name. */
async function apply(
  session: MigrationSession,
  changeIds: readonly string[],
  confirmedHighRisk: readonly string[] = changeIds,
): Promise<void> {
  await attempt("The changes were not applied.", async () => {
    session.decide(changeIds, "approved", confirmedHighRisk);
    const run = await vscode.window.withProgress({ location: VIEW, title: "Applying changes" }, () =>
      session.applyApproved(changeIds),
    );
    if (run.status === "applied") {
      const next = await vscode.window.showInformationMessage(
        `CIMP changed ${run.files.length} files.`,
        "Validate Project",
        "Roll Back",
      );
      if (next === "Validate Project") {
        await vscode.commands.executeCommand("cimp.validateProject");
      } else if (next === "Roll Back") {
        await vscode.commands.executeCommand("cimp.rollbackMigration", { runId: run.id });
      }
      return;
    }
    const reason = run.events.find((event) => event.message.startsWith("Stopped"))?.message ?? "";
    void vscode.window.showErrorMessage(
      run.status === "failed"
        ? `The changes were not applied, and all files are as before. ${reason}`
        : `Applying the changes stopped, and some files could not be put back. ${reason} Use "Recover Interrupted Migration".`,
    );
  });
}

/**
 * Approves and applies in one step, for every risk. `input` can name the changes.
 * Without it, all changes are meant. Rejected changes are left alone.
 */
export async function autoFix(session: MigrationSession, input: unknown): Promise<void> {
  const { state } = session;
  if (!state) {
    return;
  }
  const ids = isRecord(input) && Array.isArray(input.changeIds) ? (input.changeIds as readonly unknown[]) : undefined;
  const wanted = reviewedChanges(state).filter(({ change }) => ids?.includes(change.id) ?? true);
  const fixable = fixableChanges(wanted);
  const changes = fixable.map(({ change }) => change);
  if (changes.length === 0) {
    void vscode.window.showInformationMessage(
      "There is nothing to fix automatically now. The change is gone, was rejected, or waits for a later stage of the sequential plan. The direct strategy has no later stages.",
    );
    return;
  }
  const files = [...new Set(changes.map((change) => change.file))];
  if (!(await areSaved(state.workspaceRoot, files))) {
    return;
  }
  const highRisk = changes.filter((change) => change.risk === "high");
  const waiting = wanted.filter((item) => item.decision !== "rejected").length - changes.length;
  const choice = await vscode.window.showWarningMessage(
    `Fix ${changes.length} ${changes.length === 1 ? "place" : "places"} in ${files.length} ${files.length === 1 ? "file" : "files"} now?`,
    {
      modal: true,
      detail: [
        files.slice(0, 15).join("\n") + (files.length > 15 ? `\nand ${files.length - 15} more` : ""),
        highRisk.length > 0
          ? `High risk, check these afterwards:\n${highRisk.slice(0, 15).map((change) => `${change.title}, ${change.file}:${change.line}`).join("\n")}${highRisk.length > 15 ? `\nand ${highRisk.length - 15} more` : ""}`
          : "",
        waiting > 0 ? `${waiting} changes wait for a later stage of the sequential plan and stay as they are.` : "",
        newVersionNote(session, fixable),
        "CIMP saves the original files outside the project first, so you can roll back.",
      ]
        .filter(Boolean)
        .join("\n\n"),
    },
    "Fix Now",
  );
  if (choice === "Fix Now") {
    await apply(
      session,
      changes.map((change) => change.id),
      highRisk.map((change) => change.id),
    );
  }
}

/** Code that runs only after the upgrade is expected, but nobody should find out from a crash. */
function newVersionNote({ state }: MigrationSession, changes: readonly ReviewedChange[]): string {
  const planning = state?.planning;
  // Version declarations and flags always belong to the new version.
  const needing = changes.filter((item) => !item.worksOnSource && state?.codeChanges.includes(item)).length;
  if (needing === 0 || planning?.status !== "ready") {
    return "";
  }
  const { source, stages } = planning.plans[planning.selected];
  return `${needing} code ${needing === 1 ? "change needs" : "changes need"} the new version. Run the project with Node.js ${stages[0]?.to.text ?? ""} afterwards, and not with ${source.text}.`;
}

/** Rolls back a whole migration, or one file of it. */
export async function rollbackMigration(session: MigrationSession, input: unknown): Promise<void> {
  const selection = selectRun(session, input) ?? (await pickRun(session));
  if (!selection) {
    return;
  }
  const { run, file } = selection;
  const paths = file === undefined ? run.files.filter((item) => !item.restored).map((item) => item.path) : [file];
  if (paths.length === 0) {
    void vscode.window.showInformationMessage("Every file of this migration was already restored.");
    return;
  }
  if (!(await areSaved(run.workspaceRoot, paths))) {
    return;
  }
  await attempt("The rollback did not run.", async () => {
    const conflicts = await session.findRollbackConflicts(run.id, paths);
    const list = conflicts.map((conflict) => `${conflict.path}: ${conflict.reason}`).join("\n");
    if (conflicts.length === paths.length) {
      void vscode.window.showWarningMessage("CIMP cannot restore these files without losing other changes.", {
        modal: true,
        detail: `${list}\n\nCompare a file with its snapshot in the Migration history, and restore it by hand.`,
      });
      return;
    }
    const choice = await vscode.window.showWarningMessage(
      `Restore ${paths.length - conflicts.length} files to their content before the migration?`,
      { modal: true, ...(list ? { detail: `These files stay as they are:\n${list}` } : {}) },
      "Roll Back",
    );
    if (choice !== "Roll Back") {
      return;
    }
    const result = await vscode.window.withProgress({ location: VIEW, title: "Rolling back" }, () =>
      session.rollback(run.id, paths),
    );
    const message = `CIMP restored ${result.restored.length} files.`;
    if (result.conflicts.length > 0) {
      const skipped = result.conflicts.map((conflict) => conflict.path).join(", ");
      void vscode.window.showWarningMessage(`${message} Not restored: ${skipped}.`);
    } else {
      void vscode.window.showInformationMessage(message);
    }
  });
}

export async function recoverMigration(session: MigrationSession): Promise<void> {
  const run = session.state?.runs.find((item) => item.status === "applying");
  if (!run) {
    void vscode.window.showInformationMessage("No migration was interrupted.");
    return;
  }
  const choice = await vscode.window.showWarningMessage(
    "A migration was interrupted while CIMP was changing files.",
    {
      modal: true,
      detail: `It concerned ${run.files.length} files. Restore their original content, or keep them as they are now. You can still roll back later if you keep them.`,
    },
    "Restore Originals",
    "Keep Files",
  );
  if (choice === "Restore Originals") {
    await rollbackMigration(session, { runId: run.id });
  } else if (choice === "Keep Files") {
    await attempt("The migration was not recovered.", () => session.keepInterrupted(run.id));
  }
}

export async function deleteMigration(session: MigrationSession, input: unknown): Promise<void> {
  const { run } = selectRun(session, input) ?? {};
  if (!run) {
    void vscode.window.showInformationMessage("Select a migration in the Migration history of the CIMP view.");
    return;
  }
  const choice = await vscode.window.showWarningMessage(
    `Delete the migration from Node.js ${run.source} to ${run.target} from the history?`,
    {
      modal: true,
      detail: "CIMP deletes the record and the saved original files. Your project does not change, but you can no longer roll this migration back.",
    },
    "Delete",
  );
  if (choice === "Delete") {
    await attempt("The migration was not deleted.", () => session.deleteRun(run.id));
  }
}

/** Shows a file before the migration next to its current content. */
export async function compareWithSnapshot(session: MigrationSession, input: unknown): Promise<void> {
  const selection = selectRun(session, input);
  const { file } = selection ?? {};
  if (!selection || file === undefined) {
    void vscode.window.showInformationMessage("Select a file in the Migration history of the CIMP view.");
    return;
  }
  await attempt("The comparison is not available.", async () => {
    await session.compareWithSnapshot(selection.run.id, file);
    await vscode.commands.executeCommand(
      "vscode.diff",
      snapshotUri(selection.run.id, file),
      vscode.Uri.joinPath(vscode.Uri.file(selection.run.workspaceRoot), file),
      `${file} (before migration and now)`,
      { preview: true },
    );
  });
}

/** The developer sees every command and chooses which ones run. `input` can name check ids instead. */
export async function validateProject(
  session: MigrationSession,
  output: vscode.OutputChannel,
  input: unknown,
): Promise<void> {
  await attempt("The validation did not run.", async () => {
    const checks = (await session.listValidationChecks()).filter((check) => check.selectable);
    let selected: readonly string[];
    if (Array.isArray(input)) {
      selected = checks.map((check) => check.id).filter((id) => input.includes(id));
    } else if (checks.length === 0) {
      selected = [];
    } else {
      const picked = await vscode.window.showQuickPick(
        checks.map((check) => ({
          label: check.title,
          description: check.command ?? "",
          detail: check.startsProjectCode ? "Runs code of this project" : "Only reads installed packages",
          picked: check.recommended,
          id: check.id,
        })),
        {
          canPickMany: true,
          title: "Validate Project",
          placeHolder: "Choose what to run. Project scripts can write files and use the network.",
        },
      );
      if (!picked) {
        return;
      }
      selected = picked.map((item) => item.id);
    }
    output.clear();
    const state = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: "Validating", cancellable: true },
      (progress, token) => {
        const controller = new AbortController();
        token.onCancellationRequested(() => controller.abort());
        return session.validate(selected, {
          signal: controller.signal,
          onProgress: (title) => {
            progress.report({ message: title });
            output.appendLine(`\n=== ${title} ===`);
          },
          onOutput: (text) => output.append(text),
        });
      },
    );
    if (Array.isArray(input)) {
      return;
    }
    const failed = state.validation?.results.filter((item) => item.status === "failed").length ?? 0;
    const message = failed > 0 ? `${failed} checks failed.` : "No check failed. See the report for what was not verified.";
    const actions = ["Show Report", "Show Output"] as const;
    const choice = await (failed > 0
      ? vscode.window.showWarningMessage(message, ...actions)
      : vscode.window.showInformationMessage(message, ...actions));
    if (choice === "Show Report") {
      await vscode.commands.executeCommand("cimp.showValidationReport");
    } else if (choice === "Show Output") {
      output.show();
    }
  });
}

/** Tells the developer once when an analysis finds an interrupted migration. */
export function watchForInterruption(session: MigrationSession): vscode.Disposable {
  const reported = new Set<string>();
  return session.onDidChange((state) => {
    const run = state?.runs.find((item) => item.status === "applying");
    if (!run || reported.has(run.id)) {
      return;
    }
    reported.add(run.id);
    void vscode.window.showWarningMessage("A CIMP migration was interrupted.", "Recover").then((choice) => {
      if (choice) {
        void vscode.commands.executeCommand("cimp.recoverMigration");
      }
    });
  });
}

/** Unsaved edits would be lost or would overwrite the result. */
async function areSaved(root: string, files: readonly string[]): Promise<boolean> {
  const paths = new Set(files.map((file) => vscode.Uri.joinPath(vscode.Uri.file(root), file).fsPath.toLowerCase()));
  const unsaved = vscode.workspace.textDocuments.filter(
    (document) => document.isDirty && document.uri.scheme === "file" && paths.has(document.uri.fsPath.toLowerCase()),
  );
  if (unsaved.length === 0) {
    return true;
  }
  await vscode.window.showWarningMessage("Save or revert these files first.", {
    modal: true,
    detail: unsaved.map((document) => vscode.workspace.asRelativePath(document.uri)).join("\n"),
  });
  return false;
}

async function attempt(failure: string, operation: () => Promise<unknown>): Promise<void> {
  try {
    await operation();
  } catch (error) {
    if (!(error instanceof Error)) {
      throw error;
    }
    if (error.name !== "AbortError") {
      void vscode.window.showErrorMessage(`${failure} ${error.message}`);
    }
  }
}

/** Commands receive a tree node, or `{ runId, file }`. */
function selectRun(session: MigrationSession, input: unknown): { run: MigrationRun; file?: string } | undefined {
  if (!isRecord(input)) {
    return undefined;
  }
  const run = session.state?.runs.find((item) => item.id === input.runId);
  const file = run?.files.find((item) => item.path === input.runFile)?.path;
  return run && { run, ...(file === undefined ? {} : { file }) };
}

async function pickRun(session: MigrationSession): Promise<{ run: MigrationRun; file?: string } | undefined> {
  const runs = session.state?.runs.filter((run) => run.files.some((file) => !file.restored)) ?? [];
  if (runs.length === 0) {
    void vscode.window.showInformationMessage("There is no migration to roll back.");
    return undefined;
  }
  return vscode.window.showQuickPick(
    runs.map((run) => ({
      label: `Node.js ${run.source} to ${run.target}`,
      description: `${new Date(run.createdAt).toLocaleString()}, ${run.files.length} files`,
      run,
    })),
    { title: "Roll Back Migration" },
  );
}
