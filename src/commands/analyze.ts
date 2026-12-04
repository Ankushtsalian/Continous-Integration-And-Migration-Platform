import * as vscode from "vscode";
import type { Logger } from "../core/contracts";
import type { MigrationSession } from "../core/migration-orchestrator/MigrationSession";
import { WorkspaceAccessError } from "../core/workspace/WorkspaceReader";
import { errorCode } from "../utils/guards";

const NOT_TRUSTED = "CIMP needs a trusted workspace before it can read project files.";

export async function analyzeWorkspace(session: MigrationSession, logger: Logger): Promise<void> {
  if (!vscode.workspace.isTrusted) {
    void vscode.window.showWarningMessage(NOT_TRUSTED);
    return;
  }
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (folders.length === 0) {
    void vscode.window.showInformationMessage("Open a local project folder before running CIMP.");
    return;
  }
  const folder =
    folders.length === 1
      ? folders[0]
      : await vscode.window.showWorkspaceFolderPick({ placeHolder: "Choose the folder to analyze" });
  if (folder) {
    await analyzeFolder(session, logger, folder);
  }
}

/** False if there is no new analysis. The developer was then told why. */
export async function analyzeFolder(
  session: MigrationSession,
  logger: Logger,
  folder: vscode.WorkspaceFolder,
): Promise<boolean> {
  if (!vscode.workspace.isTrusted) {
    void vscode.window.showWarningMessage(NOT_TRUSTED);
    return false;
  }
  if (folder.uri.scheme !== "file") {
    void vscode.window.showErrorMessage("CIMP can analyze only folders on a local file system.");
    return false;
  }

  return vscode.window.withProgress(
    { location: { viewId: "cimp.projectAnalysis" }, title: `Analyzing ${folder.name}` },
    async () => {
      try {
        await session.analyze(folder.uri.fsPath);
        return true;
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          logger.log("info", "Analysis was replaced by a newer one");
          return false;
        }
        const reason = error instanceof WorkspaceAccessError ? error.message : describe(error);
        logger.log("error", `Analysis failed: ${reason}`);
        const choice = await vscode.window.showErrorMessage(`CIMP could not analyze ${folder.name}. ${reason}`, "Show Output");
        if (choice) {
          await vscode.commands.executeCommand("cimp.showOutput");
        }
        return false;
      }
    },
  );
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : `Unexpected failure (${errorCode(error)}).`;
}
