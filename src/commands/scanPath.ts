import path from "node:path";
import * as vscode from "vscode";
import type { Logger } from "../core/contracts";
import type { MigrationSession } from "../core/migration-orchestrator/MigrationSession";
import { scanPath, toScanPath, type PathScan } from "../core/path-scan/pathScan";
import { analyzeFolder } from "./analyze";

/**
 * Shows what the migration means for one file or folder. `input` is the resource of a context
 * menu, or a typed path. The project is analyzed first, because its versions and the files that
 * load each other decide what a single file needs. Unchanged files are not parsed again.
 */
export async function scanFileOrFolder(
  session: MigrationSession,
  logger: Logger,
  show: (path: string) => void,
  input: unknown,
): Promise<PathScan | undefined> {
  if (input instanceof vscode.Uri && input.scheme !== "file") {
    void vscode.window.showErrorMessage("CIMP can scan only files on a local file system.");
    return undefined;
  }
  if ((vscode.workspace.workspaceFolders ?? []).length === 0) {
    void vscode.window.showInformationMessage("Open a local project folder before running CIMP.");
    return undefined;
  }
  const wanted = input instanceof vscode.Uri ? input.fsPath : typeof input === "string" ? input : await askForPath();
  if (wanted === undefined || wanted.trim() === "") {
    return undefined;
  }
  const folder = await findFolder(session, wanted);
  if (!folder) {
    return undefined;
  }
  const requested = toScanPath(folder.uri.fsPath, wanted);
  if (requested === undefined) {
    void vscode.window.showWarningMessage(
      `${wanted} is outside the open folder ${folder.name}. Open its project folder in VS Code to scan it.`,
    );
    return undefined;
  }
  if (!(await analyzeFolder(session, logger, folder))) {
    return undefined;
  }
  if (!session.state?.target) {
    await vscode.commands.executeCommand("cimp.selectTargetVersion");
  }
  const { state } = session;
  if (!state) {
    return undefined;
  }
  const scan = scanPath(state, requested);
  show(scan.path);
  const unsaved = vscode.workspace.textDocuments.filter((document) => {
    const file = document.isDirty && document.uri.scheme === "file" ? toScanPath(folder.uri.fsPath, document.uri.fsPath) : undefined;
    return file !== undefined && scan.files.includes(file);
  }).length;
  if (unsaved > 0) {
    void vscode.window.showWarningMessage(
      `The scan read the saved content. Files with unsaved changes: ${unsaved}. Save them and scan again.`,
    );
  }
  return scan;
}

async function askForPath(): Promise<string | undefined> {
  const active = vscode.window.activeTextEditor?.document.uri;
  const isOnlyFolder = vscode.workspace.workspaceFolders?.length === 1;
  return vscode.window.showInputBox({
    title: "Scan File or Folder",
    prompt: "A path in this project, relative or absolute",
    placeHolder: "For example src/auth.js or src",
    ...(active?.scheme === "file" ? { value: isOnlyFolder ? vscode.workspace.asRelativePath(active, false) : active.fsPath } : {}),
  });
}

/** An absolute path names its folder. A relative one belongs to the project that is analyzed now. */
async function findFolder(session: MigrationSession, wanted: string): Promise<vscode.WorkspaceFolder | undefined> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  const text = wanted.trim().replace(/^["']/, "");
  const owner = path.isAbsolute(text) ? vscode.workspace.getWorkspaceFolder(vscode.Uri.file(text)) : undefined;
  const root = session.state?.workspaceRoot;
  const analyzed = root === undefined ? undefined : folders.find((folder) => path.relative(folder.uri.fsPath, root) === "");
  return (
    owner ??
    analyzed ??
    (folders.length === 1 ? folders[0] : vscode.window.showWorkspaceFolderPick({ placeHolder: "Choose the folder that has the path" }))
  );
}
