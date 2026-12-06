import * as vscode from "vscode";
import type { ValidationHooks } from "../core/contracts";
import type { MigrationSession, ValidationMoment } from "../core/migration-orchestrator/MigrationSession";
import { DELETED, type MigrationRun } from "../models/execution";
import { applicableChanges, canCheckBefore, fixableChanges, openHandover, reviewedChanges, type MigrationSessionState } from "../models/migration";
import { snapshotUri } from "../providers/preview/SnapshotProvider";
import type { ReviewedChange } from "../models/sourceAnalysis";
import { isRecord } from "../utils/guards";

const VIEW = { viewId: "cimp.projectAnalysis" };
const CHECK_FIRST = "Check First";
const TEST_CHANGED = "Test Changed Files";
const CHECK_FIRST_NOTE = `"${CHECK_FIRST}" runs the project's own tests before anything changes. CIMP can then tell you what the changes broke, and what was broken already.`;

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
  const canCheck = await offersCheck(session);
  const choice = await vscode.window.showWarningMessage(
    `Apply ${changes.length} approved changes to ${files.length} files?`,
    {
      modal: true,
      detail: [
        files.slice(0, 15).join("\n") + (files.length > 15 ? `\nand ${files.length - 15} more` : ""),
        waitingNote,
        newVersionNote(session, applicable),
        "CIMP saves the original files outside the project first, so you can roll back.",
        canCheck ? CHECK_FIRST_NOTE : "",
      ]
        .filter(Boolean)
        .join("\n\n"),
    },
    "Apply",
    ...(canCheck ? [CHECK_FIRST] : []),
  );
  if (choice === CHECK_FIRST) {
    if (await runCheckBefore(session)) {
      await applyApprovedChanges(session);
    }
    return;
  }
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
        { modal: true, detail: `"${TEST_CHANGED}" runs only the tests that load them.` },
        TEST_CHANGED,
        "Validate Project",
        "Roll Back",
      );
      if (next === TEST_CHANGED) {
        await vscode.commands.executeCommand("cimp.runChangedTests");
      } else if (next === "Validate Project") {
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
  const canCheck = await offersCheck(session);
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
        canCheck ? CHECK_FIRST_NOTE : "",
      ]
        .filter(Boolean)
        .join("\n\n"),
    },
    "Fix Now",
    ...(canCheck ? [CHECK_FIRST] : []),
  );
  if (choice === CHECK_FIRST) {
    if (await runCheckBefore(session)) {
      await autoFix(session, input);
    }
    return;
  }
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
  if (session.state && openHandover(session.state)) {
    // The question below must name everything that changed until now.
    await vscode.commands.executeCommand("cimp.refreshAnalysis");
  }
  const selection = selectRun(session, input) ?? (await pickRun(session));
  if (!selection) {
    return;
  }
  const { run, file } = selection;
  const isOpen = run.status === "open";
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
    const detail = [
      isOpen
        ? `This undoes everything that changed in these files since ${new Date(run.createdAt).toLocaleString()}, also your own edits:\n${paths.slice(0, 15).join("\n")}${paths.length > 15 ? `\nand ${paths.length - 15} more` : ""}`
        : "",
      list ? `These files stay as they are:\n${list}` : "",
      file === undefined && run.created && run.created.length > 0
        ? `New files stay too. Delete them yourself if you do not need them:\n${run.created.slice(0, 15).join("\n")}`
        : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    if (conflicts.length === paths.length) {
      void vscode.window.showWarningMessage("CIMP cannot restore these files without losing other changes.", {
        modal: true,
        detail: `${list}\n\nCompare a file with its snapshot in the Migration history, and restore it by hand.`,
      });
      return;
    }
    const choice = await vscode.window.showWarningMessage(
      `Restore ${paths.length - conflicts.length} files to their content before the ${run.author ? "handover to Claude" : "migration"}?`,
      { modal: true, ...(detail ? { detail } : {}) },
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

/** Deletes all migrations of the workspace from the history, after one question. */
export async function clearMigrationHistory(session: MigrationSession): Promise<void> {
  const runs = session.state?.runs ?? [];
  const deletable = runs.filter((run) => run.status !== "applying" && run.status !== "open").length;
  if (deletable === 0) {
    void vscode.window.showInformationMessage(
      runs.length === 0 ? "The migration history is empty." : "Only migrations that still need a decision are in the history: recover them or review Claude's changes first.",
    );
    return;
  }
  const kept = runs.length - deletable;
  const choice = await vscode.window.showWarningMessage(
    `Delete ${deletable === 1 ? "1 migration" : `all ${deletable} migrations`} from the history?`,
    {
      modal: true,
      detail: `CIMP deletes the records and the saved original files. Your project does not change, but you can no longer roll these migrations back.${
        kept > 0 ? ` ${kept === 1 ? "1 migration stays" : `${kept} migrations stay`}, because ${kept === 1 ? "it was" : "they were"} interrupted or Claude's changes wait for review.` : ""
      }`,
    },
    "Delete All",
  );
  if (choice === "Delete All") {
    await attempt("The migration history was not cleared.", async () => {
      const { deleted } = await session.clearHistory();
      void vscode.window.showInformationMessage(`Deleted ${deleted === 1 ? "1 migration" : `${deleted} migrations`} from the history.`);
    });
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
    const { proposed } = await session.compareWithSnapshot(selection.run.id, file);
    const entry = selection.run.files.find((item) => item.path === file);
    if (proposed === "" && entry?.afterHash === DELETED && !entry.restored) {
      // There is no file to compare with.
      await vscode.window.showTextDocument(snapshotUri(selection.run.id, file), { preview: true });
      return;
    }
    await vscode.commands.executeCommand(
      "vscode.diff",
      snapshotUri(selection.run.id, file),
      vscode.Uri.joinPath(vscode.Uri.file(selection.run.workspaceRoot), file),
      `${file} (before migration and now)`,
      { preview: true },
    );
  });
}

/** Shows everything that changed since the handover, and lets the developer decide about it. */
export async function reviewHandover(session: MigrationSession): Promise<void> {
  if (!session.state) {
    return;
  }
  await vscode.commands.executeCommand("cimp.refreshAnalysis");
  const run = session.state && (openHandover(session.state) ?? session.state.runs.find((item) => item.author));
  if (!run || (run.files.length === 0 && (run.created ?? []).length === 0)) {
    void vscode.window.showInformationMessage("No file has changed since the handover to Claude.");
    return;
  }
  const root = vscode.Uri.file(run.workspaceRoot);
  const created = run.created ?? [];
  await vscode.commands.executeCommand("vscode.changes", "CIMP: Changes since the Handover to Claude", [
    ...run.files
      .filter((file) => !file.restored)
      .map(({ path, afterHash }) => {
        const uri = vscode.Uri.joinPath(root, path);
        return [uri, snapshotUri(run.id, path), afterHash === DELETED ? undefined : uri];
      }),
    ...created.map((path) => [vscode.Uri.joinPath(root, path), undefined, vscode.Uri.joinPath(root, path)]),
  ]);
  const choice = await vscode.window.showInformationMessage(
    `${run.files.length} files changed and ${created.length} are new since the handover to Claude.`,
    { modal: true, detail: `"${TEST_CHANGED}" runs only the tests that load them.` },
    TEST_CHANGED,
    "Validate Project",
    ...(run.status === "open" ? ["Keep Changes"] : []),
    "Roll Back",
  );
  if (choice === TEST_CHANGED) {
    await vscode.commands.executeCommand("cimp.runChangedTests");
  } else if (choice === "Validate Project") {
    await vscode.commands.executeCommand("cimp.validateProject");
  } else if (choice === "Keep Changes") {
    await attempt("The handover was not ended.", () => session.finishHandover());
  } else if (choice === "Roll Back") {
    await rollbackMigration(session, { runId: run.id });
  }
}

/** Only if it could run something that is worth comparing, and nothing was changed or checked yet. */
async function offersCheck(session: MigrationSession): Promise<boolean> {
  if (!session.state || session.state.baseline || !canCheckBefore(session.state)) {
    return false;
  }
  try {
    return (await session.listValidationChecks("before")).some((check) => check.selectable && check.startsProjectCode);
  } catch {
    // Applying does not need it, and the command itself reports the reason.
    return false;
  }
}

/** True if the developer ran the check, whatever its result was. */
async function runCheckBefore(session: MigrationSession): Promise<boolean> {
  const before = session.state?.baseline;
  await vscode.commands.executeCommand("cimp.checkBeforeMigration");
  return session.state?.baseline !== before;
}

/** Runs the project's checks before any change. `input` can name check ids. */
export async function checkBeforeMigration(
  session: MigrationSession,
  output: vscode.OutputChannel,
  input: unknown,
): Promise<void> {
  await runChecks(session, output, input, "before", (state) => {
    const results = state.baseline?.results ?? [];
    const failed = results.filter((item) => item.status === "failed").length;
    void vscode.window.showInformationMessage(
      results.length === 0
        ? "No check ran, so there is nothing to compare with later."
        : `${results.length} checks ran on Node.js ${state.baseline?.runtime ?? "(another version)"}, and ${failed} failed. CIMP compares later validations with this.`,
      { modal: true },
    );
  });
}

export async function validateProject(
  session: MigrationSession,
  output: vscode.OutputChannel,
  input: unknown,
): Promise<void> {
  await runChecks(session, output, input, "now", async ({ validation, runs }) => {
    const results = validation?.results ?? [];
    const failed = results.filter((item) => item.status === "failed").length;
    const added = results.filter((item) => item.comparison === "new-failure").length;
    const compared = validation?.comparedWith === undefined ? "" : added > 0 ? ` New since the migration: ${added}.` : " None of them is new.";
    const message = failed > 0 ? `${failed} checks failed.${compared}` : "No check failed. See the report for what was not verified.";
    const run = added > 0 ? runs.find((item) => item.files.some((file) => !file.restored)) : undefined;
    const actions = ["Show Report", "Show Output", ...(run ? ["Roll Back"] : [])];
    const choice = await (failed > 0
      ? vscode.window.showWarningMessage(message, { modal: true }, ...actions)
      : vscode.window.showInformationMessage(message, { modal: true }, ...actions));
    if (choice === "Show Report") {
      await vscode.commands.executeCommand("cimp.showValidationReport");
    } else if (choice === "Show Output") {
      output.show();
    } else if (choice === "Roll Back" && run) {
      await rollbackMigration(session, { runId: run.id });
    }
  });
}

/**
 * Runs the tests that load the files that Auto-fix or Claude changed. What fails can go to
 * Claude, whose check then runs those tests again until they pass.
 */
export async function runChangedTests(session: MigrationSession, output: vscode.OutputChannel): Promise<void> {
  const root = session.state?.workspaceRoot;
  if (root === undefined || !vscode.workspace.isTrusted) {
    void vscode.window.showInformationMessage("Analyze a trusted workspace first.");
    return;
  }
  await attempt("The tests did not run.", async () => {
    // Finds what Claude changed so far, and test files that it added.
    await session.analyze(root);
    output.clear();
    const state = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: "Testing changed files", cancellable: true },
      (progress, token) => {
        const controller = new AbortController();
        token.onCancellationRequested(() => controller.abort());
        return session.runChangedTests({
          signal: controller.signal,
          onProgress: (title) => {
            progress.report({ message: title });
            output.appendLine(`
=== ${title} ===`);
          },
          onOutput: (text) => output.append(text),
        });
      },
    );
    const results = state.changedTests?.results ?? [];
    const ran = results.filter((item) => item.durationMs !== undefined);
    if (ran.length === 0) {
      const [first] = results;
      void vscode.window.showInformationMessage("No test ran.", { modal: true, detail: first?.detail ?? "Select a target version first." });
      return;
    }
    const failed = ran.flatMap((item) => (item.status === "failed" ? (item.problems ?? []) : []));
    if (failed.length === 0) {
      void vscode.window.showInformationMessage("The tests of the changed files passed.", { modal: true, detail: ran.map((item) => item.detail).join("\n") });
      return;
    }
    const choice = await vscode.window.showWarningMessage(
      `${failed.length} test ${failed.length === 1 ? "file fails" : "files fail"} after the changes.`,
      {
        modal: true,
        detail: `${failed
          .slice(0, 15)
          .map((item) => item.file)
          .join("\n")}${failed.length > 15 ? `\nand ${failed.length - 15} more` : ""}\n\nClaude's check runs them again until they pass.`,
      },
      "Fix with Claude",
      "Show Output",
    );
    if (choice === "Fix with Claude") {
      await vscode.commands.executeCommand("cimp.fixWithClaude");
    } else if (choice === "Show Output") {
      output.show();
    }
  });
}

/** The developer sees every command and chooses which ones run. `input` can name check ids instead. */
async function runChecks(
  session: MigrationSession,
  output: vscode.OutputChannel,
  input: unknown,
  moment: ValidationMoment,
  report: (state: MigrationSessionState) => Promise<void> | void,
): Promise<void> {
  await attempt("The checks did not run.", async () => {
    if (moment === "before" && session.state && !canCheckBefore(session.state)) {
      throw new Error("Files were already changed for this version. Roll that back first, or validate the project as it is.");
    }
    const checks = (await session.listValidationChecks(moment)).filter((check) => check.selectable);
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
          title: moment === "before" ? "Check Before Migration" : "Validate Project",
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
      { location: vscode.ProgressLocation.Notification, title: moment === "before" ? "Checking" : "Validating", cancellable: true },
      (progress, token) => {
        const controller = new AbortController();
        token.onCancellationRequested(() => controller.abort());
        const hooks: ValidationHooks = {
          signal: controller.signal,
          onProgress: (title) => {
            progress.report({ message: title });
            output.appendLine(`\n=== ${title} ===`);
          },
          onOutput: (text) => output.append(text),
        };
        return moment === "before" ? session.checkBefore(selected, hooks) : session.validate(selected, hooks);
      },
    );
    if (Array.isArray(input)) {
      return;
    }
    await report(state);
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

/** A burst of writes, as a sync client makes them, needs one analysis. */
const DONE_DELAY_MS = 1500;

/**
 * Refreshes the analysis when Claude's check prints DONE during a handover. The analysis then
 * ends the handover by itself, so nobody has to end it. The team folder is outside the
 * workspace, so it needs a watcher of its own.
 */
export function watchForClaudeDone(session: MigrationSession): vscode.Disposable {
  let folder: string | undefined;
  let watcher: vscode.Disposable | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      // Only an open handover waits for it. A busy session refreshes later, with the next DONE or by hand.
      if (session.state && openHandover(session.state)) {
        void vscode.commands.executeCommand("cimp.refreshAnalysis");
      }
    }, DONE_DELAY_MS);
  };
  const subscription = session.onDidChange((state) => {
    if (state?.handoverFolder === folder) {
      return;
    }
    watcher?.dispose();
    watcher = undefined;
    folder = state?.handoverFolder;
    if (folder !== undefined) {
      const files = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(folder), "*.done.json"), false, false, true);
      const events = [files.onDidCreate(refresh), files.onDidChange(refresh)];
      watcher = { dispose: () => [...events, files].forEach((item) => item.dispose()) };
    }
  });
  return {
    dispose: () => {
      clearTimeout(timer);
      watcher?.dispose();
      subscription.dispose();
    },
  };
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
