import path from "node:path";
import * as vscode from "vscode";
import { analyzeWorkspace } from "./commands/analyze";
import {
  approveAllChanges,
  approveChanges,
  previewApprovedChanges,
  previewChange,
  rejectChanges,
  resetChanges,
} from "./commands/codeChanges";
import {
  applyApprovedChanges,
  compareWithSnapshot,
  recoverMigration,
  rollbackMigration,
  validateProject,
  watchForInterruption,
} from "./commands/execution";
import { selectMigrationScope, selectMigrationStrategy } from "./commands/planOptions";
import { overrideSourceVersion, selectTargetVersion } from "./commands/selectVersions";
import type { SyntaxChecker } from "./core/contracts";
import { MigrationExecutor } from "./core/migration-executor/MigrationExecutor";
import { MigrationSession } from "./core/migration-orchestrator/MigrationSession";
import { RuleBasedMigrationPlanner } from "./core/migration-planner/MigrationPlanner";
import { ProjectDiscovery } from "./core/project-discovery/ProjectDiscovery";
import { LocalReleaseCatalog } from "./core/version-management/LocalReleaseCatalog";
import { EvidenceBasedVersionDetector } from "./core/version-management/SourceVersionDetection";
import { SystemRuntimeProbe } from "./core/version-management/SystemRuntimeProbe";
import { TargetAssessor } from "./core/version-management/TargetAssessor";
import { applicableChanges, reviewedChanges, type MigrationSessionState } from "./models/migration";
import { OutputChannelLogger } from "./providers/OutputChannelLogger";
import { ChangePreviewProvider } from "./providers/preview/ChangePreviewProvider";
import { SnapshotProvider } from "./providers/preview/SnapshotProvider";
import { ReportDocumentProvider } from "./providers/report/ReportDocumentProvider";
import { MigrationTreeProvider } from "./providers/sidebar/MigrationTreeProvider";
import { loadKnowledge } from "./rules/loader/rulePackLoader";
import { SnapshotStore } from "./rollback/SnapshotStore";
import { RuleRegistry } from "./rules/registry/RuleRegistry";
import { ProjectValidator } from "./validation/ProjectValidator";

export interface CimpApi {
  /** Read-only view of the current analysis, for other extensions and smoke tests. */
  getState(): MigrationSessionState | undefined;
}

/** Composition root: the only place where core services and VS Code adapters are wired together. */
export async function activate(context: vscode.ExtensionContext): Promise<CimpApi> {
  const output = vscode.window.createOutputChannel("CIMP", { log: true });
  // Tool output is shown as it is and kept apart from CIMP's own log.
  const toolOutput = vscode.window.createOutputChannel("CIMP Validation");
  context.subscriptions.push(output, toolOutput);
  const logger = new OutputChannelLogger(output);

  const [catalog, knowledge] = await Promise.all([
    LocalReleaseCatalog.load(context.asAbsolutePath("migration-rules/node/releases/release-lines.json")),
    loadKnowledge(context.asAbsolutePath("migration-rules/node")),
  ]);
  const registry = new RuleRegistry(knowledge.packs, knowledge.sourcePacks);
  const assessor = new TargetAssessor(catalog);
  const runStore = new SnapshotStore(path.join(context.globalStorageUri.fsPath, "migrations"), logger);
  // The parser is loaded on first use, so that it does not slow down activation.
  const syntax: SyntaxChecker = {
    findError: async (...request) => {
      const { ParserSyntaxChecker } = await import("./codemod/ParserSyntaxChecker");
      return new ParserSyntaxChecker().findError(...request);
    },
  };
  const session = new MigrationSession({
    discoverer: new ProjectDiscovery(),
    detector: new EvidenceBasedVersionDetector(catalog),
    runtimeProbe: new SystemRuntimeProbe(),
    assessor,
    planner: new RuleBasedMigrationPlanner(registry, assessor),
    sourceAnalyzer: {
      analyze: async (...request) => {
        const { SourceCodeAnalyzer } = await import("./codemod/SourceCodeAnalyzer");
        return new SourceCodeAnalyzer(registry.sourceRules).analyze(...request);
      },
    },
    executor: new MigrationExecutor(runStore, syntax, logger),
    runStore,
    validator: new ProjectValidator(syntax),
    logger,
  });

  const tree = new MigrationTreeProvider(session);
  const reports = new ReportDocumentProvider(session);
  const previews = new ChangePreviewProvider(session);
  const analyze = (): Promise<void> => analyzeWorkspace(session, logger);
  const { registerCommand } = vscode.commands;

  context.subscriptions.push(
    session,
    tree,
    reports,
    vscode.window.createTreeView("cimp.projectAnalysis", { treeDataProvider: tree, showCollapseAll: true }),
    vscode.workspace.registerTextDocumentContentProvider(ReportDocumentProvider.scheme, reports),
    vscode.workspace.registerTextDocumentContentProvider(ChangePreviewProvider.scheme, previews),
    vscode.workspace.registerTextDocumentContentProvider(SnapshotProvider.scheme, new SnapshotProvider(session)),
    watchForInterruption(session),
    session.onDidChange((state) => {
      void vscode.commands.executeCommand("setContext", "cimp.hasAnalysis", state !== undefined);
      void vscode.commands.executeCommand("setContext", "cimp.hasSourceOverride", state?.source.origin === "override" || state?.source.origin === "migration");
      void vscode.commands.executeCommand("setContext", "cimp.hasPlan", state?.planning.status === "ready");
      const changes = state ? reviewedChanges(state) : [];
      void vscode.commands.executeCommand("setContext", "cimp.hasCodeChanges", changes.length > 0);
      void vscode.commands.executeCommand(
        "setContext",
        "cimp.hasApprovedChanges",
        changes.some(({ decision }) => decision === "approved"),
      );
      void vscode.commands.executeCommand(
        "setContext",
        "cimp.canApply",
        state !== undefined && applicableChanges(state).length > 0,
      );
      void vscode.commands.executeCommand("setContext", "cimp.hasTarget", state?.target !== undefined);
      void vscode.commands.executeCommand("setContext", "cimp.hasValidation", state?.validation !== undefined);
      void vscode.commands.executeCommand(
        "setContext",
        "cimp.canRollBack",
        state?.runs.some((run) => run.files.some((file) => !file.restored)) === true,
      );
      void vscode.commands.executeCommand(
        "setContext",
        "cimp.isInterrupted",
        state?.runs.some((run) => run.status === "applying") === true,
      );
    }),
    registerCommand("cimp.analyzeWorkspace", analyze),
    registerCommand("cimp.refreshAnalysis", analyze),
    registerCommand("cimp.selectTargetVersion", (input?: unknown) => selectTargetVersion(session, assessor, input)),
    registerCommand("cimp.overrideSourceVersion", (input?: unknown) => overrideSourceVersion(session, assessor, input)),
    registerCommand("cimp.clearSourceOverride", () => session.clearSourceOverride()),
    registerCommand("cimp.selectMigrationStrategy", (input?: unknown) => selectMigrationStrategy(session, input)),
    registerCommand("cimp.selectMigrationScope", (input?: unknown) => selectMigrationScope(session, input)),
    registerCommand("cimp.previewChange", (input?: unknown) => previewChange(session, input)),
    registerCommand("cimp.approveChange", (input?: unknown) => approveChanges(session, input)),
    registerCommand("cimp.rejectChange", (input?: unknown) => rejectChanges(session, input)),
    registerCommand("cimp.resetChange", (input?: unknown) => resetChanges(session, input)),
    registerCommand("cimp.approveAllChanges", () => approveAllChanges(session)),
    registerCommand("cimp.previewApprovedChanges", () => previewApprovedChanges(session)),
    registerCommand("cimp.applyApprovedChanges", () => applyApprovedChanges(session)),
    registerCommand("cimp.rollbackMigration", (input?: unknown) => rollbackMigration(session, input)),
    registerCommand("cimp.rollbackFile", (input?: unknown) => rollbackMigration(session, input)),
    registerCommand("cimp.recoverMigration", () => recoverMigration(session)),
    registerCommand("cimp.compareWithSnapshot", (input?: unknown) => compareWithSnapshot(session, input)),
    registerCommand("cimp.validateProject", (input?: unknown) => validateProject(session, toolOutput, input)),
    registerCommand("cimp.showValidationReport", () => reports.show("validation")),
    registerCommand("cimp.showMigrationPlan", () => reports.show("plan")),
    registerCommand("cimp.comparePlans", () => reports.show("comparison")),
    registerCommand("cimp.showDiscoveryReport", () => reports.show("discovery")),
    registerCommand("cimp.showOutput", () => output.show()),
  );
  logger.log("info", "CIMP activated", {
    releaseCatalog: catalog.retrievedOn,
    rulePacks: knowledge.packs.length + knowledge.sourcePacks.length,
    rules: registry.rules.length,
    sourceRules: registry.sourceRules.length,
  });
  return { getState: () => session.state };
}

/** Everything is disposed through `context.subscriptions`, including running analysis. */
export function deactivate(): void {}
