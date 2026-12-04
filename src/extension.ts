import * as vscode from "vscode";
import { analyzeWorkspace } from "./commands/analyze";
import { selectMigrationScope, selectMigrationStrategy } from "./commands/planOptions";
import { overrideSourceVersion, selectTargetVersion } from "./commands/selectVersions";
import { MigrationSession } from "./core/migration-orchestrator/MigrationSession";
import { RuleBasedMigrationPlanner } from "./core/migration-planner/MigrationPlanner";
import { ProjectDiscovery } from "./core/project-discovery/ProjectDiscovery";
import { LocalReleaseCatalog } from "./core/version-management/LocalReleaseCatalog";
import { EvidenceBasedVersionDetector } from "./core/version-management/SourceVersionDetection";
import { SystemRuntimeProbe } from "./core/version-management/SystemRuntimeProbe";
import { TargetAssessor } from "./core/version-management/TargetAssessor";
import type { MigrationSessionState } from "./models/migration";
import { OutputChannelLogger } from "./providers/OutputChannelLogger";
import { ReportDocumentProvider } from "./providers/report/ReportDocumentProvider";
import { MigrationTreeProvider } from "./providers/sidebar/MigrationTreeProvider";
import { loadRulePacks } from "./rules/loader/rulePackLoader";
import { RuleRegistry } from "./rules/registry/RuleRegistry";

export interface CimpApi {
  /** Read-only view of the current analysis, for other extensions and smoke tests. */
  getState(): MigrationSessionState | undefined;
}

/** Composition root: the only place where core services and VS Code adapters are wired together. */
export async function activate(context: vscode.ExtensionContext): Promise<CimpApi> {
  const output = vscode.window.createOutputChannel("CIMP", { log: true });
  context.subscriptions.push(output);
  const logger = new OutputChannelLogger(output);

  const [catalog, packs] = await Promise.all([
    LocalReleaseCatalog.load(context.asAbsolutePath("migration-rules/node/releases/release-lines.json")),
    loadRulePacks(context.asAbsolutePath("migration-rules/node")),
  ]);
  const registry = new RuleRegistry(packs);
  const assessor = new TargetAssessor(catalog);
  const session = new MigrationSession({
    discoverer: new ProjectDiscovery(),
    detector: new EvidenceBasedVersionDetector(catalog),
    runtimeProbe: new SystemRuntimeProbe(),
    assessor,
    planner: new RuleBasedMigrationPlanner(registry, assessor),
    logger,
  });

  const tree = new MigrationTreeProvider(session);
  const reports = new ReportDocumentProvider(session);
  const analyze = (): Promise<void> => analyzeWorkspace(session, logger);
  const { registerCommand } = vscode.commands;

  context.subscriptions.push(
    session,
    tree,
    reports,
    vscode.window.createTreeView("cimp.projectAnalysis", { treeDataProvider: tree, showCollapseAll: true }),
    vscode.workspace.registerTextDocumentContentProvider(ReportDocumentProvider.scheme, reports),
    session.onDidChange((state) => {
      void vscode.commands.executeCommand("setContext", "cimp.hasAnalysis", state !== undefined);
      void vscode.commands.executeCommand("setContext", "cimp.hasSourceOverride", state?.source.origin === "override");
      void vscode.commands.executeCommand("setContext", "cimp.hasPlan", state?.planning.status === "ready");
    }),
    registerCommand("cimp.analyzeWorkspace", analyze),
    registerCommand("cimp.refreshAnalysis", analyze),
    registerCommand("cimp.selectTargetVersion", (input?: unknown) => selectTargetVersion(session, assessor, input)),
    registerCommand("cimp.overrideSourceVersion", (input?: unknown) => overrideSourceVersion(session, assessor, input)),
    registerCommand("cimp.clearSourceOverride", () => session.clearSourceOverride()),
    registerCommand("cimp.selectMigrationStrategy", (input?: unknown) => selectMigrationStrategy(session, input)),
    registerCommand("cimp.selectMigrationScope", (input?: unknown) => selectMigrationScope(session, input)),
    registerCommand("cimp.showMigrationPlan", () => reports.show("plan")),
    registerCommand("cimp.comparePlans", () => reports.show("comparison")),
    registerCommand("cimp.showDiscoveryReport", () => reports.show("discovery")),
    registerCommand("cimp.showOutput", () => output.show()),
  );
  logger.log("info", "CIMP activated", {
    releaseCatalog: catalog.retrievedOn,
    rulePacks: packs.length,
    rules: registry.rules.length,
  });
  return { getState: () => session.state };
}

/** Everything is disposed through `context.subscriptions`, including running analysis. */
export function deactivate(): void {}
