import * as vscode from "vscode";
import type { MigrationSession } from "../../core/migration-orchestrator/MigrationSession";
import type { TargetAssessor } from "../../core/version-management/TargetAssessor";
import { isWithin } from "../../core/workspace/WorkspaceReader";
import { isSecretPath } from "../../core/workspace/secretFiles";
import type { KnowledgeBase } from "../../rules/imported/KnowledgeBase";
import { isLearned } from "../../rules/imported/lessons";
import { isRecord } from "../../utils/guards";
import { buildTargetChoices } from "../versionChoices";
import { DASHBOARD_BOTTOM, DASHBOARD_TABS, DASHBOARD_TOP,renderDashboard, SEVERITY_FILTERS, type DashboardFilter, type DashboardInput, type DashboardSections } from "./dashboardView";

/**
 * What a button of the page can do. The page cannot name other commands, and each
 * command checks its argument and asks for confirmation as it does in the sidebar.
 */
const COMMANDS: Readonly<Record<string, string>> = {
  analyze: "cimp.analyzeWorkspace",
  scan: "cimp.scanPath",
  setTarget: "cimp.selectTargetVersion",
  overrideSource: "cimp.overrideSourceVersion",
  clearSource: "cimp.clearSourceOverride",
  setStrategy: "cimp.selectMigrationStrategy",
  setScope: "cimp.selectMigrationScope",
  preview: "cimp.previewChange",
  approve: "cimp.approveChange",
  reject: "cimp.rejectChange",
  reset: "cimp.resetChange",
  approveAll: "cimp.approveAllChanges",
  previewApproved: "cimp.previewApprovedChanges",
  autoFix: "cimp.autoFix",
  packageTask: "cimp.preparePackageTask",
  claude: "cimp.fixWithClaude",
  saveFixes: "cimp.saveLearnedFixes",
  markReviewed: "cimp.markReviewed",
  apply: "cimp.applyApprovedChanges",
  validate: "cimp.validateProject",
  testChanged: "cimp.runChangedTests",
  checkBefore: "cimp.checkBeforeMigration",
  reviewClaude: "cimp.reviewClaudeChanges",
  recover: "cimp.recoverMigration",
  rollback: "cimp.rollbackMigration",
  compare: "cimp.compareWithSnapshot",
  deleteRun: "cimp.deleteMigration",
  clearHistory: "cimp.clearMigrationHistory",
  showDiscovery: "cimp.showDiscoveryReport",
  showPlan: "cimp.showMigrationPlan",
  showComparison: "cimp.comparePlans",
  showValidation: "cimp.showValidationReport",
  showToolOutput: "cimp.showValidationOutput",
  importRules: "cimp.importRulePacks",
  removeRules: "cimp.removeRulePack",
  teamFolder: "cimp.selectTeamRulesFolder",
  shareRules: "cimp.shareRules",
  getTeamRules: "cimp.getTeamRules",
};

/** One page that shows the whole migration. It renders the session's state and runs commands. */
export class DashboardPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private filter: DashboardFilter = { severity: "all", openOnly: true };
  /** The scanned path, and the project that it belongs to. */
  private scan: { readonly root: string; readonly path: string } | undefined;
  /** Set until the page has received a new scan and can scroll to it. */
  private revealScan = false;
  private sent: DashboardSections = {};
  private pending: ReturnType<typeof setTimeout> | undefined;
  private readonly subscription: vscode.Disposable;

  public constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly session: MigrationSession,
    private readonly assessor: TargetAssessor,
    private readonly knowledge: KnowledgeBase,
    private readonly waitingFixes: () => number,
    private readonly teamFolder: () => string | undefined,
    private readonly teamSync: () => DashboardInput["teamSync"] = () => undefined,
  ) {
    this.subscription = session.onDidChange(() => this.refresh());
  }

  public show(): void {
    if (this.panel) {
      this.panel.reveal();
      return;
    }
    const resources = vscode.Uri.joinPath(this.extensionUri, "resources", "dashboard");
    const panel = vscode.window.createWebviewPanel("cimp.dashboard", "CIMP Dashboard", vscode.ViewColumn.Active, {
      enableScripts: true,
      localResourceRoots: [resources],
    });
    this.panel = panel;
    panel.onDidDispose(() => {
      this.panel = undefined;
    });
    panel.webview.onDidReceiveMessage((message: unknown) => this.receive(message));
    const uri = (name: string): string => panel.webview.asWebviewUri(vscode.Uri.joinPath(resources, name)).toString();
    panel.webview.html = createPage(panel.webview.cspSource, uri("dashboard.css"), uri("dashboard.js"));
  }

  /** Limits the lists of changes to one file or folder. They still follow the state, for example after an Auto-fix. */
  public showScan(path: string): void {
    const root = this.session.state?.workspaceRoot;
    if (root !== undefined) {
      this.scan = { root, path };
      this.revealScan = true;
      this.show();
      this.refresh();
    }
  }

  public dispose(): void {
    clearTimeout(this.pending);
    this.subscription.dispose();
    this.panel?.dispose();
  }

  /** Several changes of the state in a row need one update of the page. */
  public refresh(): void {
    clearTimeout(this.pending);
    this.pending = setTimeout(() => this.update(), 30);
  }

  private update(): void {
    if (!this.panel) {
      return;
    }
    const { state } = this.session;
    const teamFolder = this.teamFolder();
    const teamSync = this.teamSync();
    const sections = renderDashboard({
      state,
      targets: state ? buildTargetChoices(state, this.assessor) : [],
      importedPacks: this.knowledge.imported.map(({ pack }) => ({ id: pack.id, title: pack.title, rules: pack.rules.length, learned: isLearned(pack.id) })),
      filter: this.filter,
      waitingFixes: this.waitingFixes(),
      ...(teamFolder === undefined ? {} : { teamFolder }),
      ...(teamSync === undefined ? {} : { teamSync }),
      ...(this.scan && this.scan.root === state?.workspaceRoot ? { scannedPath: this.scan.path } : {}),
    });
    const changed = Object.fromEntries(Object.entries(sections).filter(([id, content]) => this.sent[id] !== content));
    this.sent = sections;
    void this.panel.webview
      .postMessage({ type: "update", sections: changed, ...(this.revealScan ? { reveal: "scan" } : {}) })
      .then((received) => {
        this.revealScan &&= !received;
      });
  }

  private async receive(message: unknown): Promise<void> {
    if (!isRecord(message)) {
      return;
    }
    const { action, argument } = message;
    if (action === "ready") {
      // A hidden page is created again when it is shown, and then needs everything.
      this.sent = {};
      this.update();
    } else if (action === "setFilter") {
      this.setFilter(argument);
    } else if (action === "clearScan") {
      this.scan = undefined;
      this.update();
    } else if (action === "openFile") {
      await this.openFile(argument);
    } else if (typeof action === "string" && Object.hasOwn(COMMANDS, action)) {
      try {
        await vscode.commands.executeCommand(COMMANDS[action] ?? "", argument ?? undefined);
      } finally {
        void this.panel?.webview.postMessage({ type: "idle" });
      }
    }
  }

  private setFilter(value: unknown): void {
    if (isRecord(value) && typeof value.severity === "string" && Object.hasOwn(SEVERITY_FILTERS, value.severity)) {
      this.filter = { severity: value.severity as DashboardFilter["severity"], openOnly: value.openOnly === true };
      this.update();
    }
  }

  private async openFile(value: unknown): Promise<void> {
    const root = this.session.state?.workspaceRoot;
    if (root === undefined || !isRecord(value) || typeof value.path !== "string") {
      return;
    }
    const uri = vscode.Uri.joinPath(vscode.Uri.file(root), value.path);
    if (!isWithin(vscode.Uri.file(root).fsPath, uri.fsPath) || isSecretPath(value.path)) {
      return;
    }
    const position = new vscode.Position(typeof value.line === "number" ? Math.max(0, value.line - 1) : 0, 0);
    try {
      await vscode.window.showTextDocument(uri, { selection: new vscode.Range(position, position), preview: true });
    } catch {
      // VS Code gives no reason that would help more than this.
      void vscode.window.showWarningMessage(`${value.path} cannot be opened. It may have been moved or deleted.`);
    }
  }
}

/** Only the two bundled files can load. There is no inline code, and no connection is possible. */
function createPage(source: string, style: string, script: string): string {
  // The header, the progress, the overview, the changes by release and the tab bar stay on top. Below them, one tab at a
  // time, in the order the work is done. The rule packs and the team folder come last, whatever the tab.
  const sections = [
    ...DASHBOARD_TOP.map((id) => `<section id="${id}"></section>`),
    ...DASHBOARD_TABS.flatMap((tab) => tab.sections.map((id) => `<section id="${id}" data-tab="${tab.id}"></section>`)),
    ...DASHBOARD_BOTTOM.map((id) => `<section id="${id}"></section>`),
  ];
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; style-src ${source}; script-src ${source}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>CIMP Dashboard</title>
<link rel="stylesheet" href="${style}">
</head>
<body>
<div id="busy" role="status" aria-live="polite"></div>
<main>${sections.join("")}</main>
<div id="tip" aria-hidden="true" hidden></div>
<script src="${script}"></script>
</body>
</html>`;
}
