import * as vscode from "vscode";
import { shownPath } from "../core/handoff/answers";
import { createTaskList } from "../core/handoff/claudeTasks";
import { writeTaskFolder, type CheckProgram } from "../core/handoff/TaskFolder";
import { scanPath } from "../core/path-scan/pathScan";
import { KEEP_FIXES, type LessonKeeper } from "./learn";
import type { Logger } from "../core/contracts";
import type { MigrationSession } from "../core/migration-orchestrator/MigrationSession";
import { fixableChanges, reviewedChanges, type MigrationSessionState } from "../models/migration";
import { isRecord } from "../utils/guards";

const CLAUDE_EXTENSION = "anthropic.claude-code";
/** Changes with the text, so that everyone agrees to what it says now. */
const CONSENT = "cimp.claudeExplained.4";

/**
 * Prepares work for Claude Code, for one finding or for everything that needs attention.
 * `input` can also limit it to one file or folder.
 * CIMP only writes the task list and opens Claude Code with a prompt. The developer sends it.
 */
export async function fixWithClaude(
  session: MigrationSession,
  program: CheckProgram,
  memory: vscode.Memento,
  lessons: { readonly keeper: LessonKeeper; readonly workspace: vscode.Memento },
  logger: Logger,
  input: unknown,
): Promise<void> {
  if (!session.state || !vscode.workspace.isTrusted) {
    void vscode.window.showInformationMessage("Analyze a trusted workspace first.");
    return;
  }
  const ruleId = isRecord(input) && typeof input.ruleId === "string" ? input.ruleId : undefined;
  const path = isRecord(input) && typeof input.path === "string" ? input.path : undefined;
  // What Claude solved before must not go to Claude again.
  await lessons.keeper.update();
  if (!session.state) {
    return;
  }
  let state: MigrationSessionState;
  try {
    // Line numbers and earlier answers must fit the code as it is now.
    state = await session.analyze(session.state.workspaceRoot);
  } catch (error) {
    void vscode.window.showErrorMessage(`The project could not be analyzed. ${error instanceof Error ? error.message : ""}`);
    return;
  }
  const folder = state.handoverFolder;
  if (folder === undefined) {
    // The task list and what Claude learns belong to the team, not to the project.
    const choice = await vscode.window.showInformationMessage(
      "CIMP keeps the work for Claude in the team folder, for example in SharePoint, and not in your project. Select that folder first.",
      "Select Team Folder",
    );
    if (choice) {
      await vscode.commands.executeCommand("cimp.selectTeamRulesFolder");
    }
    return;
  }
  const tasks = createTaskList(limit(state, path), ruleId, path);
  if (!tasks) {
    void vscode.window.showInformationMessage(
      state.planning.status !== "ready"
        ? "Select a source and a target version first."
        : ruleId !== undefined && isLaterStage(state, ruleId)
          ? "This belongs to a later stage of the sequential plan. Claude gets it when the project works on the first stop and you continue from it, or switch to the direct plan."
          : `There is nothing open for Claude${path ? ` in ${path}` : ""}.`,
    );
    return;
  }
  if (ruleId === undefined) {
    const choice = await offerAutoFix(session, path);
    if (choice === "fixed") {
      // The rest, if there is any, goes to Claude.
      return fixWithClaude(session, program, memory, lessons, logger, input);
    }
    if (choice === "stop") {
      return;
    }
  }
  if (!(await explain(memory))) {
    return;
  }
  await lessons.workspace.update(KEEP_FIXES, true);
  let notSaved: readonly string[];
  try {
    const run = await vscode.window.withProgress(
      { location: { viewId: "cimp.projectAnalysis" }, title: "Saving the project" },
      () => session.startHandover(),
    );
    notSaved = run.notSaved ?? [];
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unknown error";
    logger.log("error", "The project could not be saved before the handover", { reason });
    void vscode.window.showErrorMessage(`CIMP could not save your files first, so nothing was handed over. ${reason}`);
    return;
  }
  if (notSaved.length > 0) {
    void vscode.window.showWarningMessage(
      `CIMP could not save ${notSaved.length} files, so it cannot roll them back: ${notSaved.slice(0, 5).join(", ")}${notSaved.length > 5 ? " and others" : ""}.`,
    );
  }
  try {
    // Tests count only on the target version, as in validation.
    const testRuntime = state.planning.status === "ready" ? state.planning.plans[state.planning.selected].stages[0]?.localRuntimes[0]?.executable : undefined;
    await writeTaskFolder(folder, state.workspaceRoot, tasks, testRuntime === undefined ? program : { ...program, testRuntime });
    await lessons.keeper.startHandover();
  } catch (error) {
    logger.log("error", "The task list could not be written", { error: error instanceof Error ? error.message : "unknown error" });
    void vscode.window.showErrorMessage(`CIMP could not write the task list to the team folder. ${error instanceof Error ? error.message : ""} CIMP: Show Output has the reason.`);
    return;
  }
  logger.log("info", "Task list written", { file: tasks.file, tasks: tasks.count });
  await openClaude(state.workspaceRoot, folder, tasks.prompt, tasks.count);
}

function limit(state: MigrationSessionState, path: string | undefined): MigrationSessionState {
  return path === undefined ? state : scanPath(state, path).state;
}

/** Whatever CIMP can do itself comes first, including fixes that it learned from Claude. */
async function offerAutoFix(session: MigrationSession, path: string | undefined): Promise<"fixed" | "continue" | "stop"> {
  const fixable = (): string[] =>
    session.state ? fixableChanges(reviewedChanges(limit(session.state, path))).map(({ change }) => change.id) : [];
  const changeIds = fixable();
  const automatic = changeIds.length;
  if (automatic === 0) {
    return "continue";
  }
  const choice = await vscode.window.showInformationMessage(
    `CIMP can fix ${automatic} ${automatic === 1 ? "place" : "places"} itself first.`,
    { modal: true, detail: "That costs no Claude tokens. Then CIMP continues with the rest for Claude, if anything is left." },
    "Auto-Fix First",
    "Continue with Claude",
  );
  if (choice === "Auto-Fix First") {
    await vscode.commands.executeCommand("cimp.autoFix", { changeIds });
    return fixable().length < automatic ? "fixed" : "stop";
  }
  return choice === "Continue with Claude" ? "continue" : "stop";
}

async function explain(memory: vscode.Memento): Promise<boolean> {
  if (memory.get<boolean>(CONSENT) === true) {
    return true;
  }
  const choice = await vscode.window.showInformationMessage(
    "Hand this over to Claude Code?",
    {
      modal: true,
      detail: `CIMP writes a task list to the team folder and opens Claude Code with a prompt. Nothing is added to your project. Everyone who can open the team folder can read the list: it names files and lines of this project, but no code. Nothing starts until you send it. It saves your source and configuration files first, so you can compare and roll back what Claude changes.\n\nCIMP itself stays offline. Claude Code is a separate tool: it sends the code it reads to Anthropic and uses your Claude plan.\n\nCIMP saves the fixes that Claude writes down, and Auto-fix can use them in every project. It tests automatic fixes on an example first, and Auto-fix still asks before it changes files.`,
    },
    "Continue",
  );
  if (choice !== "Continue") {
    return false;
  }
  await memory.update(CONSENT, true);
  return true;
}

async function openClaude(workspaceRoot: string, folder: string, prompt: string, count: number): Promise<void> {
  const work = `${count === 1 ? "1 task is" : `${count} tasks are`} ready in the team folder. Allow Claude Code to use that folder when it asks.`;
  if (vscode.extensions.getExtension(CLAUDE_EXTENSION)) {
    const link = vscode.Uri.parse(`${vscode.env.uriScheme}://${CLAUDE_EXTENSION}/open?prompt=${encodeURIComponent(prompt)}`);
    if (await vscode.env.openExternal(link)) {
      void vscode.window.showInformationMessage(
        `${work} Press Enter in Claude Code to start. When it is done, run CIMP: Review Claude's Changes.`,
      );
      return;
    }
  }
  const terminal = vscode.window.createTerminal({ name: "CIMP: Claude", cwd: vscode.Uri.file(workspaceRoot) });
  terminal.show();
  // --add-dir lets Claude Code read and write the task list outside the project.
  terminal.sendText(`claude --add-dir "${shownPath(folder)}" "${prompt}"`, false);
  const copy = await vscode.window.showInformationMessage(
    `${work} Press Enter in the terminal to start Claude Code. When it is done, run CIMP: Review Claude's Changes.`,
    "Copy Prompt",
  );
  if (copy === "Copy Prompt") {
    await vscode.env.clipboard.writeText(prompt);
  }
}

/** A rule that only a later stage of the selected plan has. */
function isLaterStage({ planning }: MigrationSessionState, ruleId: string): boolean {
  if (planning.status !== "ready") {
    return false;
  }
  const [first, ...later] = planning.plans[planning.selected].stages;
  const has = (stage: typeof first): boolean => stage?.findings.some(({ rule }) => rule.id === ruleId) ?? false;
  return !has(first) && later.some(has);
}
