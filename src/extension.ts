import * as vscode from "vscode";
import { analyzeWorkspace } from "./commands/analyze";
import { overrideSourceVersion, selectTargetVersion } from "./commands/selectVersions";
import { MigrationSession } from "./core/migration-orchestrator/MigrationSession";
import { ProjectDiscovery } from "./core/project-discovery/ProjectDiscovery";
import { LocalReleaseCatalog } from "./core/version-management/LocalReleaseCatalog";
import { EvidenceBasedVersionDetector } from "./core/version-management/SourceVersionDetection";
import { SystemRuntimeProbe } from "./core/version-management/SystemRuntimeProbe";
import { TargetAssessor } from "./core/version-management/TargetAssessor";
import type { MigrationSessionState } from "./models/migration";
import { OutputChannelLogger } from "./providers/OutputChannelLogger";
import { ReportDocumentProvider } from "./providers/report/ReportDocumentProvider";
import { MigrationTreeProvider } from "./providers/sidebar/MigrationTreeProvider";

export interface CimpApi {
  /** Read-only view of the current analysis, for other extensions and smoke tests. */
  getState(): MigrationSessionState | undefined;
}

/** Composition root: the only place where core services and VS Code adapters are wired together. */
export async function activate(context: vscode.ExtensionContext): Promise<CimpApi> {
  const output = vscode.window.createOutputChannel("CIMP", { log: true });
  context.subscriptions.push(output);
  const logger = new OutputChannelLogger(output);

  const catalogPath = context.asAbsolutePath("migration-rules/node/releases/release-lines.json");
  const catalog = await LocalReleaseCatalog.load(catalogPath);
  const assessor = new TargetAssessor(catalog);
  const session = new MigrationSession({
    discoverer: new ProjectDiscovery(),
    detector: new EvidenceBasedVersionDetector(catalog),
    runtimeProbe: new SystemRuntimeProbe(),
    assessor,
    logger,
  });

  const tree = new MigrationTreeProvider(session);
  const report = new ReportDocumentProvider(session);
  const analyze = (): Promise<void> => analyzeWorkspace(session, logger);
  const { registerCommand } = vscode.commands;

  context.subscriptions.push(
    session,
    tree,
    report,
    vscode.window.createTreeView("cimp.projectAnalysis", { treeDataProvider: tree, showCollapseAll: true }),
    vscode.workspace.registerTextDocumentContentProvider(ReportDocumentProvider.scheme, report),
    session.onDidChange((state) => {
      void vscode.commands.executeCommand("setContext", "cimp.hasAnalysis", state !== undefined);
      void vscode.commands.executeCommand("setContext", "cimp.hasSourceOverride", state?.source.origin === "override");
    }),
    registerCommand("cimp.analyzeWorkspace", analyze),
    registerCommand("cimp.refreshAnalysis", analyze),
    registerCommand("cimp.selectTargetVersion", (input?: unknown) => selectTargetVersion(session, assessor, input)),
    registerCommand("cimp.overrideSourceVersion", (input?: unknown) => overrideSourceVersion(session, assessor, input)),
    registerCommand("cimp.clearSourceOverride", () => session.clearSourceOverride()),
    registerCommand("cimp.showDiscoveryReport", () => report.show()),
    registerCommand("cimp.showOutput", () => output.show()),
  );
  logger.log("info", "CIMP activated", { releaseCatalog: catalog.retrievedOn });
  return { getState: () => session.state };
}

/** Everything is disposed through `context.subscriptions`, including running analysis. */
export function deactivate(): void {}
