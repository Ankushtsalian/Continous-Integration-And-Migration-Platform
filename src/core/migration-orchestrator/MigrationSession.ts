import { applyChanges } from "../../codemod/generator/textEdits";
import type { FileConflict, MigrationRun, RollbackResult, ValidationReport } from "../../models/execution";
import { applicableChanges, reviewedChanges, type MigrationSessionState, type SourceSelection } from "../../models/migration";
import { PLAN_AREAS, type MigrationStrategy, type PlanArea, type PlanningState } from "../../models/migrationPlan";
import type { NodeVersion } from "../../models/nodeVersion";
import type { ChangeDecision, CodeChange, ReviewedChange } from "../../models/sourceAnalysis";
import { byText, errorCode, unique } from "../../utils/guards";
import { hashText } from "../../utils/hash";
import type {
  LocalRuntimeProbe,
  Logger,
  MigrationPlanner,
  ProjectDiscoverer,
  ProjectValidation,
  RunStore,
  SourceAnalyzer,
  SourceVersionDetector,
  ValidationCheck,
  ValidationHooks,
  ValidationRequest,
} from "../contracts";
import type { MigrationExecutor } from "../migration-executor/MigrationExecutor";
import type { TargetAssessor, VersionInputResult } from "../version-management/TargetAssessor";
import { decodeText } from "../workspace/textEncoding";
import { readAnswers } from "../handoff/answers";
import { WorkspaceReader } from "../workspace/WorkspaceReader";

export interface MigrationSessionDependencies {
  readonly discoverer: ProjectDiscoverer;
  readonly detector: SourceVersionDetector;
  readonly runtimeProbe: LocalRuntimeProbe;
  readonly assessor: TargetAssessor;
  readonly planner: MigrationPlanner;
  readonly sourceAnalyzer: SourceAnalyzer;
  readonly executor: MigrationExecutor;
  readonly runStore: RunStore;
  readonly validator: ProjectValidation;
  readonly logger: Logger;
}

type Analysis = Pick<
  MigrationSessionState,
  "workspaceRoot" | "metadata" | "detection" | "localRuntimes" | "sourceCode" | "runs" | "answers"
>;
const BUSY = {
  writing: "CIMP is changing files. Wait until it has finished.",
  validating: "A validation is running. Wait until it has finished, or cancel it.",
} as const;

type Listener = (state: MigrationSessionState | undefined) => void;

export interface ChangePreview {
  readonly original: string;
  readonly proposed: string;
}

/**
 * The facade that user interfaces talk to. It keeps the last analysis, so
 * changing versions, strategy or scope never scans the project again.
 */
export class MigrationSession {
  private readonly listeners = new Set<Listener>();
  private analysis: Analysis | undefined;
  /** The workspace that the selections below belong to. */
  private selectionRoot: string | undefined;
  private planner: MigrationPlanner;
  private sourceAnalyzer: SourceAnalyzer;
  private sourceOverride: NodeVersion | undefined;
  /** The source version before CIMP changed the declarations. */
  private heldSource: NodeVersion | undefined;
  private target: NodeVersion | undefined;
  private strategy: MigrationStrategy = "direct";
  private scope: readonly PlanArea[] = PLAN_AREAS;
  private readonly decisions = new Map<string, Exclude<ChangeDecision, "pending">>();
  private current: MigrationSessionState | undefined;
  private running: AbortController | undefined;
  private validation: MigrationSessionState["validation"];
  /** Set while files are being written, or project tools run on them. */
  private exclusive: "writing" | "validating" | undefined;

  public constructor(private readonly dependencies: MigrationSessionDependencies) {
    this.planner = dependencies.planner;
    this.sourceAnalyzer = dependencies.sourceAnalyzer;
  }

  public get state(): MigrationSessionState | undefined {
    return this.current;
  }

  public onDidChange(listener: Listener): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  /** Starting a new analysis cancels one that is still running. */
  public async analyze(workspaceRoot: string, signal?: AbortSignal): Promise<MigrationSessionState> {
    this.requireIdle();
    this.running?.abort();
    const controller = new AbortController();
    this.running = controller;
    const combined = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
    const { discoverer, detector, runtimeProbe, logger } = this.dependencies;
    const { sourceAnalyzer } = this;
    const startedAt = performance.now();

    try {
      combined.throwIfAborted();
      const files = await WorkspaceReader.open(workspaceRoot);
      const [metadata, localRuntimes] = await Promise.all([
        discoverer.discover(files, combined),
        runtimeProbe.probe(files.root, combined),
      ]);
      const detection = await detector.detect(files, metadata, localRuntimes, combined);
      const sourceCode = await sourceAnalyzer.analyze(files, metadata.files.sourceFiles, combined);
      for (const { file, reason } of sourceCode.skippedFiles) {
        logger.log("warn", "Source file not analyzed", { file, reason });
      }
      const runs = await this.dependencies.runStore.list(files.root);
      const answers = await readAnswers(files, metadata.files.sourceFiles);
      combined.throwIfAborted();

      if (this.selectionRoot !== files.root) {
        this.selectionRoot = files.root;
        this.sourceOverride = undefined;
        this.heldSource = undefined;
        this.target = undefined;
        this.strategy = "direct";
        this.scope = PLAN_AREAS;
        this.decisions.clear();
      }
      this.analysis = { workspaceRoot: files.root, metadata, detection, localRuntimes, sourceCode, runs, answers };
      this.validation = undefined;
      for (const warning of [...metadata.warnings, ...detection.warnings, ...localRuntimes.warnings]) {
        logger.log("warn", warning);
      }
      logger.log("info", "Analysis complete", {
        files: metadata.scannedFileCount,
        sourceFiles: sourceCode.analyzedFiles,
        skippedSourceFiles: sourceCode.skippedFiles.length,
        evidence: detection.evidence.length,
        status: detection.status,
        durationMs: Math.round(performance.now() - startedAt),
      });
      return this.publish(this.analysis);
    } finally {
      if (this.running === controller) {
        this.running = undefined;
      }
    }
  }

  /**
   * Uses other rules from now on. Results of the old rules must not be mixed with the new
   * ones, so the current analysis ends. Selections and decisions stay for the next one.
   */
  public changeRules(planner: MigrationPlanner, sourceAnalyzer: SourceAnalyzer): void {
    this.requireIdle();
    this.running?.abort();
    this.planner = planner;
    this.sourceAnalyzer = sourceAnalyzer;
    this.analysis = undefined;
    this.validation = undefined;
    this.current = undefined;
    for (const listener of this.listeners) {
      listener(undefined);
    }
  }

  public setTarget(input: string): VersionInputResult {
    const analysis = this.requireAnalysis();
    const result = this.dependencies.assessor.parseInput(input);
    if (result.ok) {
      this.target = result.version;
      this.validation = undefined;
      this.dependencies.logger.log("info", "Target version set", { target: result.version.text });
      this.publish(analysis);
    }
    return result;
  }

  public setSourceOverride(input: string): VersionInputResult {
    const analysis = this.requireAnalysis();
    const result = this.dependencies.assessor.parseInput(input);
    if (result.ok) {
      this.sourceOverride = result.version;
      this.heldSource = undefined;
      this.dependencies.logger.log("info", "Source version overridden", { source: result.version.text });
      this.publish(analysis);
    }
    return result;
  }

  public clearSourceOverride(): void {
    if ((this.sourceOverride ?? this.heldSource) && this.analysis) {
      this.sourceOverride = undefined;
      this.heldSource = undefined;
      this.dependencies.logger.log("info", "Source version override cleared");
      this.publish(this.analysis);
    }
  }

  public setStrategy(strategy: MigrationStrategy): void {
    const analysis = this.requireAnalysis();
    this.strategy = strategy;
    this.publish(analysis);
  }

  /** Limits what the plans cover. Plans state what was left out. */
  public setScope(scope: readonly PlanArea[]): void {
    const analysis = this.requireAnalysis();
    if (scope.length === 0) {
      throw new Error("Select at least one area.");
    }
    this.scope = scope;
    this.publish(analysis);
  }

  /**
   * Records decisions about changes of the selected plan. Only `applyApproved` edits files.
   * A high-risk change is approved only when its id is in `confirmedHighRisk`.
   */
  public decide(
    changeIds: readonly string[],
    decision: ChangeDecision,
    confirmedHighRisk: readonly string[] = [],
  ): void {
    const analysis = this.requireAnalysis();
    const changes = changeIds.map((id) => this.requireChange(id));
    if (decision === "approved" && changes.some(({ id, risk }) => risk === "high" && !confirmedHighRisk.includes(id))) {
      throw new Error("A high-risk change needs its own confirmation.");
    }
    for (const { id } of changes) {
      if (decision === "pending") {
        this.decisions.delete(id);
      } else {
        this.decisions.set(id, decision);
      }
    }
    this.dependencies.logger.log("info", "Code change decision", { decision, changes: changes.length });
    this.publish(analysis);
  }

  /** The file before and after the given changes, which must all belong to it. */
  public async previewChanges(changeIds: readonly string[]): Promise<ChangePreview> {
    const { workspaceRoot } = this.requireAnalysis();
    const changes = changeIds.map((id) => this.requireChange(id));
    const [first] = changes;
    if (!first || changes.some((change) => change.file !== first.file)) {
      throw new Error("A preview needs changes of one file.");
    }
    const original = await (await WorkspaceReader.open(workspaceRoot)).readText(first.file);
    if (hashText(original) !== first.fileHash) {
      throw new Error(`${first.file} has changed since the analysis. Refresh the analysis first.`);
    }
    return { original, proposed: applyChanges(original, changes) };
  }

  /**
   * Writes approved changes to the project, after saving the original files. Only
   * approved changes that belong to the current stage are accepted.
   */
  public async applyApproved(changeIds: readonly string[]): Promise<MigrationRun> {
    const state = this.requireState();
    const applicable = new Map(applicableChanges(state).map(({ change }) => [change.id, change]));
    const changes = changeIds.map((id) => {
      const change = applicable.get(id);
      if (!change) {
        throw new Error("A change is not approved, or is not part of the current stage. Refresh the analysis.");
      }
      return change;
    });
    const source = state.source.version;
    // A sequential migration reaches the target with its last stage.
    const target = state.planning.status === "ready" ? state.planning.plans[state.planning.selected].stages[0]?.to : undefined;
    if (!source || !target) {
      throw new Error("Select the source and target versions first.");
    }
    return this.write(async (files) => {
      const run = await this.dependencies.executor.apply(files, { source: source.text, target: target.text }, changes);
      if (run.status !== "failed" && state.source.origin === "detected") {
        // The declarations name the new version now. The plan must still start at the old one.
        this.heldSource = source;
      }
      return run;
    });
  }

  /** Files that a rollback would leave alone, because someone changed them after the migration. */
  public async findRollbackConflicts(runId: string, paths?: readonly string[]): Promise<FileConflict[]> {
    const run = this.requireRun(runId);
    return this.dependencies.executor.findConflicts(await WorkspaceReader.open(run.workspaceRoot), run, paths);
  }

  public async rollback(runId: string, paths?: readonly string[]): Promise<RollbackResult> {
    const run = this.requireRun(runId);
    return this.write(async (files) => {
      const result = await this.dependencies.executor.rollback(files, run, paths);
      if (result.run.status === "rolled-back") {
        this.heldSource = undefined;
      }
      return result;
    });
  }

  /** Accepts the files of an interrupted run as they are. */
  public async keepInterrupted(runId: string): Promise<MigrationRun> {
    const run = this.requireRun(runId);
    return this.write((files) => this.dependencies.executor.keep(files, run));
  }

  /** Deletes a run from the history with its saved originals. It can then not be rolled back. */
  public async deleteRun(runId: string): Promise<void> {
    this.requireIdle();
    const run = this.requireRun(runId);
    if (run.status === "applying") {
      throw new Error("Recover the interrupted migration first.");
    }
    await this.dependencies.runStore.remove(run);
    this.dependencies.logger.log("info", "Migration deleted from the history", { run: run.id });
    await this.refreshRuns(run.workspaceRoot);
  }

  /** The file before a run and now. */
  public async compareWithSnapshot(runId: string, file: string): Promise<ChangePreview> {
    const run = this.requireRun(runId);
    const original = decodeText(await this.dependencies.runStore.readOriginal(run, file));
    return { original, proposed: await (await WorkspaceReader.open(run.workspaceRoot)).readText(file) };
  }

  public async listValidationChecks(): Promise<ValidationCheck[]> {
    return this.dependencies.validator.listChecks(await this.createValidationRequest());
  }

  public async validate(selected: readonly string[], hooks: ValidationHooks = {}): Promise<MigrationSessionState> {
    this.requireIdle();
    const analysis = this.requireAnalysis();
    this.exclusive = "validating";
    try {
      const report = await this.dependencies.validator.validate(await this.createValidationRequest(), selected, hooks);
      // The user may have chosen another target while the checks ran.
      if (this.validationStage().target?.text === report.target) {
        this.validation = report;
        await this.recordValidation(report);
      }
      const count = (status: string): number => report.results.filter((item) => item.status === status).length;
      this.dependencies.logger.log("info", "Validation finished", {
        target: report.target,
        passed: count("passed"),
        failed: count("failed"),
        warnings: count("warning"),
      });
      return this.publish({ ...analysis, runs: this.requireAnalysis().runs });
    } finally {
      this.exclusive = undefined;
    }
  }

  /** Cancels running work and drops listeners. */
  public dispose(): void {
    this.running?.abort();
    this.listeners.clear();
  }

  /** Throws while files are being written, or project tools run on them. */
  public requireIdle(): void {
    if (this.exclusive) {
      throw new Error(BUSY[this.exclusive]);
    }
  }

  private requireAnalysis(): Analysis {
    if (!this.analysis) {
      throw new Error("Analyze a workspace before selecting versions.");
    }
    return this.analysis;
  }

  private requireState(): MigrationSessionState {
    this.requireAnalysis();
    if (!this.current) {
      throw new Error("Analyze a workspace first.");
    }
    return this.current;
  }

  private requireRun(id: string): MigrationRun {
    const run = this.analysis?.runs.find((item) => item.id === id);
    if (!run) {
      throw new Error("This migration is not in the history of this workspace. Refresh the analysis.");
    }
    return run;
  }

  /** Adds the result to the newest applied migration, so the history shows what was verified. */
  private async recordValidation(report: ValidationReport): Promise<void> {
    const { runs, workspaceRoot } = this.requireAnalysis();
    const run = runs.find((item) => item.status === "applied");
    if (!run) {
      return;
    }
    const count = (status: ValidationReport["results"][number]["status"]): number =>
      report.results.filter((item) => item.status === status).length;
    const message = `Validated for Node.js ${report.target}${report.runtime === undefined ? " without that runtime" : ""}: ${count("passed")} passed, ${count("failed")} failed, ${count("warning")} warnings, ${count("not-available")} not available.`;
    try {
      await this.dependencies.runStore.save({ ...run, events: [...run.events, { at: report.finishedAt, message }] });
      this.analysis = { ...this.requireAnalysis(), runs: await this.dependencies.runStore.list(workspaceRoot) };
    } catch (error) {
      // The result itself is complete and shown.
      this.dependencies.logger.log("warn", "The validation was not added to the history", { reason: errorCode(error) });
    }
  }

  private async refreshRuns(workspaceRoot: string): Promise<void> {
    const runs = await this.dependencies.runStore.list(workspaceRoot);
    this.publish({ ...this.requireAnalysis(), runs });
  }

  /** Runs one writing operation at a time, and then analyzes the new content. */
  private async write<T>(operation: (files: WorkspaceReader) => Promise<T>): Promise<T> {
    this.requireIdle();
    const { workspaceRoot } = this.requireAnalysis();
    this.running?.abort();
    this.exclusive = "writing";
    let result: T;
    try {
      result = await operation(await WorkspaceReader.open(workspaceRoot));
    } finally {
      this.exclusive = undefined;
    }
    // Published first, so that the run can be rolled back even if the new analysis fails.
    const runs = await this.dependencies.runStore.list(workspaceRoot);
    this.validation = undefined;
    this.publish({ ...this.requireAnalysis(), runs });
    try {
      await this.analyze(workspaceRoot);
    } catch (error) {
      this.dependencies.logger.log("warn", "The analysis after changing files did not finish. Refresh it.", {
        reason: error instanceof Error ? error.name : "unknown error",
      });
    }
    return result;
  }

  /** The version to validate: the first stop of the plan, or the target if there is no plan. */
  private validationStage(): Pick<ValidationRequest, "stage" | "targetRuntimes"> & { target?: NodeVersion } {
    const { planning, target } = this.requireState();
    const stage = planning.status === "ready" ? planning.plans[planning.selected].stages[0] : undefined;
    if (stage) {
      return { stage, target: stage.to, targetRuntimes: stage.localRuntimes };
    }
    return { ...(target ? { target: target.version } : {}), targetRuntimes: target?.localRuntimes ?? [] };
  }

  private async createValidationRequest(): Promise<ValidationRequest> {
    const { workspaceRoot, metadata, sourceCode, localRuntimes, runs } = this.requireAnalysis();
    const { target, targetRuntimes, stage } = this.validationStage();
    if (!target) {
      throw new Error("Select a target version first.");
    }
    const sources = new Set(metadata.files.sourceFiles);
    const changed = runs
      .filter((run) => run.status === "applied")
      .flatMap((run) => run.files.filter((file) => !file.restored && sources.has(file.path)).map((file) => file.path));
    return {
      files: await WorkspaceReader.open(workspaceRoot),
      metadata,
      sourceCode,
      target,
      targetRuntimes,
      otherRuntimes: localRuntimes.runtimes.filter((runtime) => !targetRuntimes.includes(runtime)),
      ...(stage ? { stage } : {}),
      changedFiles: unique(changed).sort(byText),
    };
  }

  private requireChange(id: string): CodeChange {
    const reviewed = reviewedChanges(this.requireState()).find(({ change }) => change.id === id);
    if (!reviewed) {
      throw new Error("This change is not part of the current plan. Refresh the analysis.");
    }
    return reviewed.change;
  }

  private reviewChanges(
    { sourceCode }: Analysis,
    planning: PlanningState,
  ): Pick<MigrationSessionState, "codeChanges" | "configurationChanges"> {
    if (planning.status === "unavailable") {
      return { codeChanges: [], configurationChanges: [] };
    }
    const { stages } = planning.plans[planning.selected];
    const changes = new Map(sourceCode.changes.map((change) => [change.id, change]));
    const review = (change: CodeChange, worksOnSource: boolean, waitsForStage?: number): ReviewedChange => ({
      change,
      decision: this.decisions.get(change.id) ?? "pending",
      worksOnSource,
      ...(waitsForStage === undefined ? {} : { waitsForStage }),
    });
    const inOrder = (items: ReviewedChange[]): ReviewedChange[] =>
      items.sort((left, right) => byText(left.change.file, right.change.file) || left.change.line - right.change.line);
    // Later stages change the same declarations again, so only the first stage's are current.
    const configuration = new Map(
      (stages[0]?.configurationChanges ?? []).flatMap(({ change }) => (change ? [[change.id, change] as const] : [])),
    );
    return {
      codeChanges: inOrder(
        stages.flatMap((stage, index) =>
          stage.codeChanges.flatMap(({ changeId, worksOnSource, worksAtFirstStop }) => {
            const change = changes.get(changeId);
            return change
              ? [review(change, worksOnSource, worksOnSource || worksAtFirstStop ? undefined : index + 1)]
              : [];
          }),
        ),
      ),
      configurationChanges: inOrder([...configuration.values()].map((change) => review(change, false))),
    };
  }

  private publish(analysis: Analysis): MigrationSessionState {
    this.analysis = analysis;
    const source = this.selectSource(analysis);
    const planning = this.planner.plan({
      source: source.version,
      target: this.target,
      strategy: this.strategy,
      scope: this.scope,
      metadata: analysis.metadata,
      evidence: analysis.detection.evidence,
      localRuntimes: analysis.localRuntimes,
      sourceCode: analysis.sourceCode,
    });
    const state: MigrationSessionState = {
      ...analysis,
      source,
      ...(this.target
        ? { target: this.dependencies.assessor.assess(this.target, source.version, analysis.localRuntimes) }
        : {}),
      planning,
      ...this.reviewChanges(analysis, planning),
      ...(this.validation ? { validation: this.validation } : {}),
    };
    this.current = state;
    for (const listener of this.listeners) {
      listener(state);
    }
    return state;
  }

  private selectSource({ detection }: Analysis): SourceSelection {
    if (this.sourceOverride) {
      return { version: this.sourceOverride, origin: "override" };
    }
    if (this.heldSource) {
      return { version: this.heldSource, origin: "migration" };
    }
    return detection.version ? { version: detection.version, origin: "detected" } : { origin: "none" };
  }
}
