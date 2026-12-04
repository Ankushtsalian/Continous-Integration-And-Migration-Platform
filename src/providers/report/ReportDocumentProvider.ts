import * as vscode from "vscode";
import type { MigrationSession } from "../../core/migration-orchestrator/MigrationSession";
import { renderDiscoveryReport } from "../../core/reporting/discoveryReport";
import { renderMigrationPlan, renderPlanComparison } from "../../core/reporting/planReport";
import type { MigrationSessionState } from "../../models/migration";

const REPORTS = {
  discovery: { path: "/CIMP-Discovery-Report.md", render: renderDiscoveryReport },
  plan: {
    path: "/CIMP-Migration-Plan.md",
    render: (state: MigrationSessionState) => renderMigrationPlan(state.planning),
  },
  comparison: {
    path: "/CIMP-Plan-Comparison.md",
    render: (state: MigrationSessionState) => renderPlanComparison(state.planning),
  },
} as const;

export type ReportName = keyof typeof REPORTS;

/** Serves reports as read-only virtual documents, so nothing is written to the project. */
export class ReportDocumentProvider implements vscode.TextDocumentContentProvider, vscode.Disposable {
  public static readonly scheme = "cimp-report";

  private readonly changeEmitter = new vscode.EventEmitter<vscode.Uri>();
  private readonly subscription: vscode.Disposable;
  public readonly onDidChange = this.changeEmitter.event;

  public constructor(private readonly session: MigrationSession) {
    this.subscription = session.onDidChange(() => {
      for (const { path } of Object.values(REPORTS)) {
        this.changeEmitter.fire(toUri(path));
      }
    });
  }

  public provideTextDocumentContent(uri: vscode.Uri): string {
    const report = Object.values(REPORTS).find(({ path }) => path === uri.path);
    const { state } = this.session;
    if (!report) {
      return "This report does not exist.\n";
    }
    return state ? report.render(state) : "Run **CIMP: Analyze Workspace** to create this report.\n";
  }

  public async show(name: ReportName): Promise<void> {
    await vscode.commands.executeCommand("markdown.showPreview", toUri(REPORTS[name].path));
  }

  public dispose(): void {
    this.subscription.dispose();
    this.changeEmitter.dispose();
  }
}

function toUri(path: string): vscode.Uri {
  return vscode.Uri.parse(`${ReportDocumentProvider.scheme}:${path}`);
}
