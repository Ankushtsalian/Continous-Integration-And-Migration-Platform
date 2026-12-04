import * as vscode from "vscode";
import type { MigrationSession } from "../../core/migration-orchestrator/MigrationSession";
import type { CodeChange } from "../../models/sourceAnalysis";

/** Serves the result of code changes as read-only documents for the diff editor. */
export class ChangePreviewProvider implements vscode.TextDocumentContentProvider {
  public static readonly scheme = "cimp-preview";

  public constructor(private readonly session: MigrationSession) {}

  public async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const { original, proposed } = await this.session.previewChanges(changeIdsOf(uri));
    return uri.fragment === "original" ? original : proposed;
  }
}

/** The path ends with the file name, so the editor picks the right language. */
export function previewUri(changes: readonly CodeChange[], side: "original" | "proposed"): vscode.Uri {
  return vscode.Uri.from({
    scheme: ChangePreviewProvider.scheme,
    path: `/${changes[0]?.file ?? ""}`,
    query: JSON.stringify(changes.map((change) => change.id)),
    fragment: side,
  });
}

export function changeIdsOf(uri: vscode.Uri): string[] {
  const ids: unknown = JSON.parse(uri.query);
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
}
