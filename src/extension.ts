import path from "node:path";
import * as vscode from "vscode";
import { analyzeWorkspace } from "./commands/analyze";
import { fixWithClaude } from "./commands/claude";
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
  autoFix,
  checkBeforeMigration,
  compareWithSnapshot,
  clearMigrationHistory,
  deleteMigration,
  recoverMigration,
  reviewHandover,
  rollbackMigration,
  validateProject,
  runChangedTests,
  watchForClaudeDone,
  watchForInterruption,
} from "./commands/execution";
import { LessonKeeper } from "./commands/learn";
import { preparePackageTask } from "./commands/packageTasks";
import { markReviewed } from "./commands/review";
import { selectMigrationScope, selectMigrationStrategy } from "./commands/planOptions";
import { importRulePacks, removeRulePack, type RuleUser } from "./commands/rulePacks";
import { scanFileOrFolder } from "./commands/scanPath";
import { TeamRules } from "./commands/teamRules";
import { handoverFolder } from "./core/handoff/answers";
import { overrideSourceVersion, selectTargetVersion } from "./commands/selectVersions";
import type { RuleCompiler, SourceAnalyzer, SyntaxChecker } from "./core/contracts";
import { HandoverTracker } from "./core/migration-executor/HandoverTracker";
import { MigrationExecutor } from "./core/migration-executor/MigrationExecutor";
import { MigrationSession } from "./core/migration-orchestrator/MigrationSession";
import { RuleBasedMigrationPlanner } from "./core/migration-planner/MigrationPlanner";
import { ProjectDiscovery } from "./core/project-discovery/ProjectDiscovery";
import { LocalReleaseCatalog } from "./core/version-management/LocalReleaseCatalog";
import { EvidenceBasedVersionDetector } from "./core/version-management/SourceVersionDetection";
import { SystemRuntimeProbe } from "./core/version-management/SystemRuntimeProbe";
import { TargetAssessor } from "./core/version-management/TargetAssessor";
import { applicableChanges, canCheckBefore, reviewedChanges, type MigrationSessionState } from "./models/migration";
import { DashboardPanel } from "./providers/dashboard/DashboardPanel";
import { OutputChannelLogger } from "./providers/OutputChannelLogger";
import { ChangePreviewProvider } from "./providers/preview/ChangePreviewProvider";
import { SnapshotProvider } from "./providers/preview/SnapshotProvider";
import { ReportDocumentProvider } from "./providers/report/ReportDocumentProvider";
import { MigrationAssistant } from "./providers/editor/MigrationAssistant";
import { MigrationTreeProvider } from "./providers/sidebar/MigrationTreeProvider";
import { ImportedPackStore } from "./rules/imported/ImportedPackStore";
import { KnowledgeBase } from "./rules/imported/KnowledgeBase";
import { loadKnowledge } from "./rules/loader/rulePackLoader";
import { SnapshotStore } from "./rollback/SnapshotStore";
import type { RuleRegistry } from "./rules/registry/RuleRegistry";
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

  const [catalog, bundled] = await Promise.all([
    LocalReleaseCatalog.load(context.asAbsolutePath("migration-rules/node/releases/release-lines.json")),
    loadKnowledge(context.asAbsolutePath("migration-rules/node")),
  ]);
  // The parser is loaded on first use, so that it does not slow down activation.
  const compiler: RuleCompiler = {
    readModule: async (...request) => (await import("./codemod/readRuleModule")).readRuleModule(...request),
    verify: async (rules) => {
      if (rules.length > 0) {
        const { SourceCodeAnalyzer } = await import("./codemod/SourceCodeAnalyzer");
        new SourceCodeAnalyzer(rules);
      }
    },
    checkEvidence: async (rule) => (await import("./codemod/fixEvidence")).checkEvidence(rule),
  };
  const knowledge = new KnowledgeBase(
    bundled,
    new ImportedPackStore(path.join(context.globalStorageUri.fsPath, "rule-packs"), logger),
    compiler,
    logger,
  );
  const notLoaded = await knowledge.load();
  const assessor = new TargetAssessor(catalog);
  const runStore = new SnapshotStore(path.join(context.globalStorageUri.fsPath, "migrations"), logger);
  const syntax: SyntaxChecker = {
    findError: async (...request) => {
      const { ParserSyntaxChecker } = await import("./codemod/ParserSyntaxChecker");
      return new ParserSyntaxChecker().findError(...request);
    },
  };
  let sourceAnalyzer = createSourceAnalyzer(knowledge.registry);
  const session = new MigrationSession({
    discoverer: new ProjectDiscovery(),
    detector: new EvidenceBasedVersionDetector(catalog),
    runtimeProbe: new SystemRuntimeProbe(),
    assessor,
    planner: new RuleBasedMigrationPlanner(knowledge.registry, assessor),
    sourceAnalyzer,
    executor: new MigrationExecutor(runStore, syntax, logger),
    handovers: new HandoverTracker(runStore, logger),
    runStore,
    validator: new ProjectValidator(syntax),
    logger,
    // Read when a project is analyzed, after `team` exists.
    handoverFolder: (workspaceRoot) => (team.folder === undefined ? undefined : handoverFolder(team.folder, workspaceRoot)),
  });

  const tree = new MigrationTreeProvider(session);
  const reports = new ReportDocumentProvider(session);
  const previews = new ChangePreviewProvider(session);
  const analyze = (): Promise<void> => analyzeWorkspace(session, logger);
  const dashboard = new DashboardPanel(context.extensionUri, session, assessor, knowledge, () => lessons.waiting, () => team.folder, () => team.status);
  const assistant = new MigrationAssistant(
    session,
    () => ({ analyzer: sourceAnalyzer, sourceRulesFor: (ruleId) => knowledge.registry.sourceRulesFor(ruleId) }),
    logger,
  );
  const ruleUser: RuleUser = {
    requireIdle: () => session.requireIdle(),
    useChangedRules: async () => {
      const repeat = session.state !== undefined;
      sourceAnalyzer = createSourceAnalyzer(knowledge.registry);
      session.changeRules(new RuleBasedMigrationPlanner(knowledge.registry, assessor), sourceAnalyzer);
      if (repeat) {
        await analyze();
      }
    },
  };
  const team = new TeamRules(knowledge, ruleUser, context.globalState, logger);
  const lessons = new LessonKeeper(session, knowledge, ruleUser, context.workspaceState, logger, () => team.sync().then(() => undefined));
  const analyzeAndCheckTeam = async (): Promise<void> => {
    await analyze();
    void team.sync();
  };
  const checkProgram = {
    runtime: process.execPath,
    script: context.asAbsolutePath("dist/check.js"),
    storage: path.join(context.globalStorageUri.fsPath, "rule-packs"),
  };
  const { registerCommand } = vscode.commands;

  context.subscriptions.push(
    session,
    tree,
    reports,
    dashboard,
    assistant,
    lessons,
    lessons.onDidChange(() => dashboard.refresh()),
    team,
    team.onDidChange(() => dashboard.refresh()),
    vscode.window.createTreeView("cimp.projectAnalysis", { treeDataProvider: tree, showCollapseAll: true }),
    vscode.workspace.registerTextDocumentContentProvider(ReportDocumentProvider.scheme, reports),
    vscode.workspace.registerTextDocumentContentProvider(ChangePreviewProvider.scheme, previews),
    vscode.workspace.registerTextDocumentContentProvider(SnapshotProvider.scheme, new SnapshotProvider(session)),
    watchForInterruption(session),
    watchForClaudeDone(session),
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
      void vscode.commands.executeCommand("setContext", "cimp.canCheckBefore", state !== undefined && canCheckBefore(state));
      void vscode.commands.executeCommand("setContext", "cimp.hasHandover", state?.runs.some((run) => run.author) === true);
      void vscode.commands.executeCommand(
        "setContext",
        "cimp.isInterrupted",
        state?.runs.some((run) => run.status === "applying") === true,
      );
    }),
    registerCommand("cimp.analyzeWorkspace", analyzeAndCheckTeam),
    registerCommand("cimp.refreshAnalysis", analyzeAndCheckTeam),
    registerCommand("cimp.scanPath", (input?: unknown) => scanFileOrFolder(session, logger, (path) => dashboard.showScan(path), input)),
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
    registerCommand("cimp.autoFix", (input?: unknown) => autoFix(session, input)),
    registerCommand("cimp.preparePackageTask", (input?: unknown) => preparePackageTask(session, input)),
    registerCommand("cimp.fixWithClaude", (input?: unknown) =>
      fixWithClaude(
        session,
        checkProgram,
        context.globalState,
        { keeper: lessons, workspace: context.workspaceState },
        logger,
        input,
      ),
    ),
    registerCommand("cimp.saveLearnedFixes", () => lessons.review()),
    registerCommand("cimp.markReviewed", (input?: unknown) => markReviewed(session, logger, input)),
    registerCommand("cimp.applyApprovedChanges", () => applyApprovedChanges(session)),
    registerCommand("cimp.rollbackMigration", (input?: unknown) => rollbackMigration(session, input)),
    registerCommand("cimp.rollbackFile", (input?: unknown) => rollbackMigration(session, input)),
    registerCommand("cimp.recoverMigration", () => recoverMigration(session)),
    registerCommand("cimp.deleteMigration", (input?: unknown) => deleteMigration(session, input)),
    registerCommand("cimp.clearMigrationHistory", () => clearMigrationHistory(session)),
    registerCommand("cimp.compareWithSnapshot", (input?: unknown) => compareWithSnapshot(session, input)),
    registerCommand("cimp.checkBeforeMigration", (input?: unknown) => checkBeforeMigration(session, toolOutput, input)),
    registerCommand("cimp.reviewClaudeChanges", () => reviewHandover(session)),
    registerCommand("cimp.validateProject", (input?: unknown) => validateProject(session, toolOutput, input)),
    registerCommand("cimp.runChangedTests", () => runChangedTests(session, toolOutput)),
    registerCommand("cimp.showValidationReport", () => reports.show("validation")),
    registerCommand("cimp.showMigrationPlan", () => reports.show("plan")),
    registerCommand("cimp.comparePlans", () => reports.show("comparison")),
    registerCommand("cimp.showDiscoveryReport", () => reports.show("discovery")),
    registerCommand("cimp.showValidationOutput", () => toolOutput.show()),
    registerCommand("cimp.openDashboard", () => dashboard.show()),
    registerCommand("cimp.importRulePacks", (input?: unknown) => importRulePacks(knowledge, ruleUser, input)),
    registerCommand("cimp.removeRulePack", (input?: unknown) => removeRulePack(knowledge, ruleUser, input)),
    registerCommand("cimp.selectTeamRulesFolder", (input?: unknown) => team.selectFolder(input)),
    registerCommand("cimp.shareRules", () => team.syncAndReport(true)),
    registerCommand("cimp.getTeamRules", () => team.syncAndReport(false)),
    registerCommand("cimp.showOutput", () => output.show()),
  );
  logger.log("info", "CIMP activated", {
    releaseCatalog: catalog.retrievedOn,
    rulePacks: bundled.packs.length + bundled.sourcePacks.length,
    importedRulePacks: knowledge.imported.length,
    rules: knowledge.registry.rules.length,
    sourceRules: knowledge.registry.sourceRules.length,
  });
  if (notLoaded.length > 0) {
    void vscode.window.showWarningMessage(
      `CIMP could not load these imported rule packs: ${notLoaded.map(({ id, reason }) => `${id} (${reason})`).join(" ")}`,
    );
  }
  // Merged first, so that the team folder offers no fix that this computer has under its new name.
  void lessons.mergeStages().then(() => team.sync());
  return { getState: () => session.state };
}

/** One analyzer per set of rules, because it remembers its results for unchanged files. */
function createSourceAnalyzer({ sourceRules }: RuleRegistry): SourceAnalyzer {
  let analyzer: SourceAnalyzer | undefined;
  const load = async (): Promise<SourceAnalyzer> => {
    const { SourceCodeAnalyzer } = await import("./codemod/SourceCodeAnalyzer");
    return (analyzer ??= new SourceCodeAnalyzer(sourceRules));
  };
  return {
    analyze: async (...request) => (await load()).analyze(...request),
    analyzeText: async (...request) => (await load()).analyzeText(...request),
  };
}

/** Everything is disposed through `context.subscriptions`, including running analysis. */
export function deactivate(): void {}
