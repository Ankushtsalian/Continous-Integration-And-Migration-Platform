import * as vscode from "vscode";
import type { MigrationSession } from "../../core/migration-orchestrator/MigrationSession";

/** Serves the original content of migrated files, read-only. */
export class SnapshotProvider implements vscode.TextDocumentContentProvider {
  public static readonly scheme = "cimp-snapshot";

  public constructor(private readonly session: MigrationSession) {}

  public async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    return (await this.session.compareWithSnapshot(uri.query, uri.path.slice(1))).original;
  }
}

export function snapshotUri(runId: string, file: string): vscode.Uri {
  return vscode.Uri.from({ scheme: SnapshotProvider.scheme, path: `/${file}`, query: runId });
}
