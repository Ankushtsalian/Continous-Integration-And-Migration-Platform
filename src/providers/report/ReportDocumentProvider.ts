import * as vscode from "vscode";
import type { MigrationSession } from "../../core/migration-orchestrator/MigrationSession";
import { renderDiscoveryReport } from "../../core/reporting/discoveryReport";

/** Serves the report as a read-only virtual document, so nothing is written to the project. */
export class ReportDocumentProvider implements vscode.TextDocumentContentProvider, vscode.Disposable {
  public static readonly scheme = "cimp-report";
  private static readonly uri = vscode.Uri.parse(`${ReportDocumentProvider.scheme}:/CIMP-Discovery-Report.md`);

  private readonly changeEmitter = new vscode.EventEmitter<vscode.Uri>();
  private readonly subscription: vscode.Disposable;
  public readonly onDidChange = this.changeEmitter.event;

  public constructor(private readonly session: MigrationSession) {
    this.subscription = session.onDidChange(() => this.changeEmitter.fire(ReportDocumentProvider.uri));
  }

  public provideTextDocumentContent(): string {
    const { state } = this.session;
    return state ? renderDiscoveryReport(state) : "Run **CIMP: Analyze Workspace** to create this report.\n";
  }

  public async show(): Promise<void> {
    await vscode.commands.executeCommand("markdown.showPreview", ReportDocumentProvider.uri);
  }

  public dispose(): void {
    this.subscription.dispose();
    this.changeEmitter.dispose();
  }
}
