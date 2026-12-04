import path from "node:path";
import * as vscode from "vscode";
import type { MigrationSession } from "../core/migration-orchestrator/MigrationSession";
import { PACKAGE_TASK_COMMANDS, taskFolders, type PackageTask } from "../core/reporting/packageTasks";

const MAX_TERMINALS = 10;

/**
 * Types an npm command into a terminal for each package and leaves it there. npm uses
 * the network and runs install scripts, so only the developer starts it.
 */
export function preparePackageTask(session: MigrationSession, input: unknown): void {
  const { state } = session;
  if (!state) {
    return;
  }
  const task: PackageTask = input === "rebuild" ? "rebuild" : "install";
  const folders = taskFolders(task, state.metadata);
  if (folders.length === 0) {
    void vscode.window.showInformationMessage(
      task === "install" ? "No lockfile has the old npm format." : "No package with an npm lockfile was found.",
    );
    return;
  }
  for (const folder of folders.slice(0, MAX_TERMINALS)) {
    const terminal = vscode.window.createTerminal({
      name: `CIMP: ${folder || path.basename(state.workspaceRoot)}`,
      cwd: vscode.Uri.joinPath(vscode.Uri.file(state.workspaceRoot), folder),
    });
    terminal.show();
    terminal.sendText(PACKAGE_TASK_COMMANDS[task], false);
  }
  const version = state.target ? `Node.js ${state.target.version.text}` : "the target version";
  void vscode.window.showInformationMessage(
    `${PACKAGE_TASK_COMMANDS[task]} is ready in ${Math.min(folders.length, MAX_TERMINALS)} ${folders.length === 1 ? "terminal" : "terminals"}. Check that the terminal uses ${version}, then press Enter in each one. npm downloads packages. When it is done, refresh the analysis.`,
  );
}
