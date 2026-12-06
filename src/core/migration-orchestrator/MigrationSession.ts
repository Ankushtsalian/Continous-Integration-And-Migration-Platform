import { applyChanges } from "../../codemod/generator/textEdits";
import { DELETED, type FileConflict, type MigrationRun, type RollbackResult, type ValidationReport } from "../../models/execution";
import { applicableChanges, canCheckBefore, changedSourceFiles, openHandover, reviewedChanges, type MigrationSessionState, type SourceSelection } from "../../models/migration";
import { PLAN_AREAS, type MigrationStrategy, type PlanArea, type PlanningState } from "../../models/migrationPlan";
import type { NodeVersion } from "../../models/nodeVersion";
import type { ProjectMetadata } from "../../models/projectMetadata";
import type { ChangeDecision, CodeChange, ReviewedChange } from "../../models/sourceAnalysis";
import { byText, errorCode } from "../../utils/guards";
import { hashBytes, hashText } from "../../utils/hash";
import { assessChange, readExperience, recordOutcomes, type Experience } from "../confidence/assessChange";
import { compareWithBaseline, toBaseline } from "../confidence/compareWithBaseline";
import type {
  FileAnalysis,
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
import type { HandoverTracker } from "../migration-executor/HandoverTracker";
import type { MigrationExecutor } from "../migration-executor/MigrationExecutor";
import type { TargetAssessor, VersionInputResult } from "../version-management/TargetAssessor";
import { decodeText } from "../workspace/textEncoding";
import { lastDone, readAnswers } from "../handoff/answers";
import { isLintCheck } from "../handoff/claudeTasks";
import { isChangedTestsCheck } from "../../validation/relatedTests";
import { MAX_SNAPSHOT_BYTES, WorkspaceAccessError, WorkspaceReader } from "../workspace/WorkspaceReader";

export interface MigrationSessionDependencies {
  readonly discoverer: ProjectDiscoverer;
  readonly detector: SourceVersionDetector;
  readonly runtimeProbe: LocalRuntimeProbe;
  readonly assessor: TargetAssessor;
  readonly planner: MigrationPlanner;
  readonly sourceAnalyzer: SourceAnalyzer;
  readonly executor: MigrationExecutor;
  readonly handovers: HandoverTracker;
  readonly runStore: RunStore;
  readonly validator: ProjectValidation;
  readonly logger: Logger;
  /** The folder of the project in the team folder, if there is a team folder. */
  readonly handoverFolder?: (workspaceRoot: string) => string | undefined;
}

type Analysis = Pick<
  MigrationSessionState,
  "workspaceRoot" | "metadata" | "detection" | "localRuntimes" | "sourceCode" | "runs" | "answers" | "handoverFolder"
> & { readonly experience: Experience };

/** `before` gives the state that later validations are compared with. */
export type ValidationMoment = "before" | "now";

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
  /**
   * The stop of the current step, from the source that the step started at. Once Auto-fix or
   * Claude has fixed the step, the plan would skip the stop; it stays until the person continues.
   */
  private heldStop: { readonly stop: NodeVersion; readonly from: NodeVersion } | undefined;
  private target: NodeVersion | undefined;
  private strategy: MigrationStrategy = "direct";
  private scope: readonly PlanArea[] = PLAN_AREAS;
  private readonly decisions = new Map<string, Exclude<ChangeDecision, "pending">>();
  private current: MigrationSessionState | undefined;
  private running: AbortController | undefined;
  private validation: MigrationSessionState["validation"];
  private lint: MigrationSessionState["lint"];
  private changedTests: MigrationSessionState["changedTests"];
  /** A check before the migration, until a run stores it. */
  private baseline: ValidationReport | undefined;
  /** Set while files are being written, or project tools run on them. */
  private exclusive: "writing" | "validating" | undefined;

  public constructor(private readonly dependencies: MigrationSessionDependencies) {
    this.planner = dependencies.planner;
    this.sourceAnalyzer = dependencies.sourceAnalyzer;
  }

  private handoverFolderOf(workspaceRoot: string): string | undefined {
    try {
      return this.dependencies.handoverFolder?.(workspaceRoot);
    } catch (error) {
      this.dependencies.logger.log("warn", "The team folder cannot hold task lists", { reason: error instanceof Error ? error.message : "unknown error" });
      return undefined;
    }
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
      const handoverFolder = this.handoverFolderOf(files.root);
      const runs = await this.updateHandover(files, metadata, handoverFolder);
      const experience = await this.readExperience();
      const answers = await readAnswers(handoverFolder, files.root, metadata.files.sourceFiles);
      combined.throwIfAborted();

      if (this.selectionRoot !== files.root) {
        this.selectionRoot = files.root;
        this.sourceOverride = undefined;
        this.heldSource = undefined;
        this.heldStop = undefined;
        this.target = undefined;
        this.baseline = undefined;
        this.strategy = "direct";
        this.scope = PLAN_AREAS;
        this.decisions.clear();
        this.lint = undefined;
        this.changedTests = undefined;
      }
      this.analysis = { workspaceRoot: files.root, metadata, detection, localRuntimes, sourceCode, runs, answers, experience, ...(handoverFolder === undefined ? {} : { handoverFolder }) };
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
      this.heldStop = undefined;
      this.dependencies.logger.log("info", "Source version overridden", { source: result.version.text });
      this.publish(analysis);
    }
    return result;
  }

  public clearSourceOverride(): void {
    if ((this.sourceOverride ?? this.heldSource) && this.analysis) {
      this.sourceOverride = undefined;
      this.heldSource = undefined;
      this.heldStop = undefined;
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
      const run = await this.dependencies.executor.apply(files, this.origin(source, target), changes);
      if (run.status !== "failed" && state.source.origin !== "migration") {
        // The declarations name the new version now. The plan must still start at the old one,
        // and stop at this version until the person continues from it.
        this.heldSource = source;
        this.sourceOverride = undefined;
      }
      if (run.status !== "failed") {
        this.heldStop = { stop: target, from: source };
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
    const { workspaceRoot } = this.requireRun(runId);
    return this.write(async (files) => {
      // `write` has just ended an open handover, so its record is another one now.
      const run = (await this.dependencies.runStore.list(workspaceRoot)).find((item) => item.id === runId);
      if (!run) {
        throw new Error("Nothing has changed since the handover.");
      }
      const result = await this.dependencies.executor.rollback(files, run, paths);
      if (result.run.status === "rolled-back") {
        this.heldSource = undefined;
        this.heldStop = undefined;
      }
      return result;
    });
  }

  /**
   * Saves the project before an assistant changes it. A handover that is still open goes on,
   * because the assistant can still be working on it.
   */
  public async startHandover(): Promise<MigrationRun> {
    this.requireIdle();
    const { workspaceRoot, metadata } = this.requireAnalysis();
    const { source, runs } = this.requireState();
    const open = openHandover({ runs });
    if (open) {
      return open;
    }
    if (runs.some((run) => run.status === "applying")) {
      throw new Error("An earlier migration was interrupted. Recover it first.");
    }
    const { target } = this.validationStage();
    if (!source.version || !target) {
      throw new Error("Select the source and target versions first.");
    }
    this.exclusive = "writing";
    try {
      const files = await WorkspaceReader.open(workspaceRoot);
      const run = await this.dependencies.handovers.start(files, this.origin(source.version, target), metadata);
      // Claude works on this stop only. Once it is fixed, the plan must not skip it before the person continues.
      if (this.requireState().planning.status === "ready" && target.text !== this.target?.text) {
        this.heldStop = { stop: target, from: source.version };
      }
      await this.refreshRuns(workspaceRoot);
      return run;
    } finally {
      this.exclusive = undefined;
    }
  }

  /** Ends an open handover and keeps its changes. Later edits are then protected from a rollback. */
  public async finishHandover(): Promise<void> {
    await this.write(async () => undefined);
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

  /**
   * Deletes every run of this workspace from the history, with its saved originals. An
   * interrupted run and an open handover to Claude stay, because they still need a decision.
   */
  public async clearHistory(): Promise<{ readonly deleted: number; readonly kept: number }> {
    this.requireIdle();
    const { workspaceRoot, runs } = this.requireAnalysis();
    const deletable = runs.filter((run) => run.status !== "applying" && run.status !== "open");
    try {
      for (const run of deletable) {
        await this.dependencies.runStore.remove(run);
      }
    } finally {
      // Also after a failure, so that the history shows what is left.
      await this.refreshRuns(workspaceRoot);
    }
    this.dependencies.logger.log("info", "Migration history cleared", { runs: deletable.length });
    return { deleted: deletable.length, kept: runs.length - deletable.length };
  }

  /** The file before a run and now. */
  public async compareWithSnapshot(runId: string, file: string): Promise<ChangePreview> {
    const run = this.requireRun(runId);
    const original = decodeText(await this.dependencies.runStore.readOriginal(run, file));
    const isGone = run.files.some((item) => item.path === file && item.afterHash === DELETED && !item.restored);
    const proposed = isGone ? "" : await (await WorkspaceReader.open(run.workspaceRoot)).readText(file, MAX_SNAPSHOT_BYTES);
    return { original, proposed };
  }

  public async listValidationChecks(moment: ValidationMoment = "now"): Promise<ValidationCheck[]> {
    return this.dependencies.validator.listChecks(await this.createValidationRequest(moment));
  }

  /** Runs the project's own checks on the code as it is, so that a later validation shows what is new. */
  public async checkBefore(selected: readonly string[], hooks: ValidationHooks = {}): Promise<MigrationSessionState> {
    this.requireIdle();
    const analysis = this.requireAnalysis();
    if (!canCheckBefore(this.requireState())) {
      throw new Error("Files were already changed for this version. Roll that back first.");
    }
    const { target } = this.validationStage();
    this.exclusive = "validating";
    try {
      const request = await this.createValidationRequest("before");
      const report = await this.dependencies.validator.validate(request, selected, hooks);
      this.baseline = toBaseline(report, target?.text ?? report.target);
      this.dependencies.logger.log("info", "Project checked before the migration", {
        checks: this.baseline.results.length,
        failed: this.baseline.results.filter((item) => item.status === "failed").length,
      });
      return this.publish(analysis);
    } finally {
      this.exclusive = undefined;
    }
  }

  public async validate(selected: readonly string[], hooks: ValidationHooks = {}): Promise<MigrationSessionState> {
    this.requireIdle();
    const analysis = this.requireAnalysis();
    this.exclusive = "validating";
    try {
      const raw = await this.dependencies.validator.validate(await this.createValidationRequest("now"), selected, hooks);
      const report = compareWithBaseline(raw, this.currentBaseline(raw.target));
      // The user may have chosen another target while the checks ran.
      if (this.validationStage().target?.text === report.target) {
        this.validation = report;
        const lint = report.results.filter(({ id }) => isLintCheck(id));
        // A validation without the lint check says nothing about lint.
        if (lint.length > 0) {
          this.lint = lint;
        }
        this.keepChangedTests(report);
        await this.recordValidation(report);
      }
      const count = (status: string): number => report.results.filter((item) => item.status === status).length;
      this.dependencies.logger.log("info", "Validation finished", {
        target: report.target,
        passed: count("passed"),
        failed: count("failed"),
        warnings: count("warning"),
      });
      const { runs, experience } = this.requireAnalysis();
      return this.publish({ ...analysis, runs, experience });
    } finally {
      this.exclusive = undefined;
    }
  }

  /**
   * Runs only the tests of the files that Auto-fix or Claude changed. The last full
   * validation stays as it is, because these results say nothing about the other checks.
   */
  public async runChangedTests(hooks: ValidationHooks = {}): Promise<MigrationSessionState> {
    this.requireIdle();
    const analysis = this.requireAnalysis();
    this.exclusive = "validating";
    try {
      const request = { ...(await this.createValidationRequest("now")), changedTestsOnly: true };
      const checks = await this.dependencies.validator.listChecks(request);
      const report = await this.dependencies.validator.validate(
        request,
        checks.filter((check) => check.selectable).map((check) => check.id),
        hooks,
      );
      if (this.validationStage().target?.text === report.target) {
        this.keepChangedTests(report);
      }
      this.dependencies.logger.log("info", "Tests of changed files finished", {
        target: report.target,
        failed: report.results.filter((item) => item.status === "failed").length,
      });
      return this.publish(analysis);
    } finally {
      this.exclusive = undefined;
    }
  }

  /**
   * Kept only if tests ran. A check that could not run, for example without the target
   * runtime, must not look like a run, nor hide the result of an earlier one.
   */
  private keepChangedTests(report: ValidationReport): void {
    const results = report.results.filter(({ id }) => isChangedTestsCheck(id));
    if (results.some(({ durationMs, status }) => durationMs !== undefined && status !== "manual")) {
      this.changedTests = { finishedAt: report.finishedAt, results };
    }
  }

  /** The same risk and confidence as in the plan, for the text of an open file. */
  public assess({ usages, changes }: FileAnalysis): FileAnalysis {
    const { sourceCode, experience } = this.requireAnalysis();
    return {
      usages,
      changes: changes.map(
        (change) =>
          assessChange(
            change,
            usages.filter((usage) => usage.changeId === change.id),
            sourceCode.links,
            experience,
          ).change,
      ),
    };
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

  private origin(source: NodeVersion, target: NodeVersion): Pick<MigrationRun, "source" | "target" | "baseline"> {
    const baseline = this.currentBaseline(target.text);
    return { source: source.text, target: target.text, ...(baseline ? { baseline } : {}) };
  }

  /** The runs keep it, so it survives a reload of the window. */
  private currentBaseline(target: string): ValidationReport | undefined {
    const stored = (this.analysis?.runs ?? []).filter((run) => run.files.some((file) => !file.restored)).map((run) => run.baseline);
    return [this.baseline, ...stored].find((item) => item?.target === target);
  }

  /**
   * Reads what changed since the handover. Once the check of Claude printed DONE after the
   * handover started, Claude is done: the handover ends by itself and its changes are kept, as
   * with "Keep Changes". They stay in the history, where they can be reviewed and rolled back.
   */
  private async updateHandover(files: WorkspaceReader, metadata: ProjectMetadata, folder: string | undefined): Promise<MigrationRun[]> {
    const { runStore, handovers, logger } = this.dependencies;
    const runs = await runStore.list(files.root);
    const open = openHandover({ runs });
    if (!open) {
      return runs;
    }
    try {
      const done = await lastDone(folder);
      const isDone = done !== undefined && done >= Date.parse(open.createdAt);
      if (isDone) {
        logger.log("info", "The handover ended, because the check of Claude printed DONE", { run: open.id });
      }
      const updated = isDone ? await handovers.finish(files, open, metadata) : await handovers.update(files, open, metadata);
      return runs.flatMap((run) => (run === open ? (updated ?? []) : run));
    } catch (error) {
      logger.log("error", "The changes since the handover could not be read", { run: open.id, reason: errorCode(error) });
      return runs;
    }
  }

  /** Without it, changes are only assessed by their rules. That must not stop an analysis. */
  private async readExperience(): Promise<Experience> {
    try {
      return readExperience(await this.dependencies.runStore.listAll());
    } catch (error) {
      this.dependencies.logger.log("warn", "Earlier results could not be read", { reason: errorCode(error) });
      return new Map();
    }
  }

  /** Adds the result to the newest applied migration, so the history shows what was verified. */
  private async recordValidation(report: ValidationReport): Promise<void> {
    const { runs, workspaceRoot, metadata, sourceCode } = this.requireAnalysis();
    const applied = runs.filter((item) => item.status === "applied");
    const [run] = applied;
    if (!run) {
      return;
    }
    const count = (status: ValidationReport["results"][number]["status"]): number =>
      report.results.filter((item) => item.status === status).length;
    const message = `Validated for Node.js ${report.target}${report.runtime === undefined ? " without that runtime" : ""}: ${count("passed")} passed, ${count("failed")} failed, ${count("warning")} warnings, ${count("not-available")} not available.${describeNew(report)}`;
    try {
      const files = await WorkspaceReader.open(workspaceRoot);
      const tested = sourceCode.links?.tested ?? new Set<string>();
      for (const item of applied) {
        const recorded = recordOutcomes(item, report, await findUnchanged(files, item), tested, metadata);
        const events = item === run ? [...item.events, { at: report.finishedAt, message }] : item.events;
        if (item === run || JSON.stringify(recorded) !== JSON.stringify(item)) {
          await this.dependencies.runStore.save({ ...recorded, events });
        }
      }
      this.analysis = {
        ...this.requireAnalysis(),
        runs: await this.dependencies.runStore.list(workspaceRoot),
        experience: await this.readExperience(),
      };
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
    const { workspaceRoot, metadata } = this.requireAnalysis();
    this.running?.abort();
    this.exclusive = "writing";
    let result: T;
    try {
      const files = await WorkspaceReader.open(workspaceRoot);
      // What CIMP writes now must not count as the work of an assistant.
      const open = openHandover({ runs: await this.dependencies.runStore.list(workspaceRoot) });
      if (open) {
        await this.dependencies.handovers.finish(files, open, metadata);
      }
      result = await operation(files);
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
  private validationStage({ planning, target } = this.requireState()): Pick<ValidationRequest, "stage" | "targetRuntimes"> & { target?: NodeVersion } {
    const stage = planning.status === "ready" ? planning.plans[planning.selected].stages[0] : undefined;
    if (stage) {
      return { stage, target: stage.to, targetRuntimes: stage.localRuntimes };
    }
    return { ...(target ? { target: target.version } : {}), targetRuntimes: target?.localRuntimes ?? [] };
  }

  private async createValidationRequest(moment: ValidationMoment): Promise<ValidationRequest> {
    const { workspaceRoot, metadata, sourceCode, localRuntimes, runs } = this.requireAnalysis();
    const { stage, ...now } = this.validationStage();
    if (!now.target) {
      throw new Error("Select a target version first.");
    }
    const source = this.requireState().source.version;
    const sourceRuntimes = source ? this.dependencies.assessor.assess(source, source, localRuntimes).localRuntimes : [];
    // The old code belongs on the old version. If that is not installed, the new one at least shows what fails there already.
    const { target, targetRuntimes } =
      moment === "before" && source && sourceRuntimes.length > 0
        ? { target: source, targetRuntimes: sourceRuntimes }
        : { target: now.target, targetRuntimes: now.targetRuntimes };
    return {
      files: await WorkspaceReader.open(workspaceRoot),
      metadata,
      sourceCode,
      target,
      targetRuntimes,
      otherRuntimes: localRuntimes.runtimes.filter((runtime) => !targetRuntimes.includes(runtime)),
      ...(stage ? { stage } : {}),
      ...(moment === "before" ? { toolsOnly: true } : {}),
      // An open handover counts too: what Claude changed so far is tested before it is kept.
      changedFiles: changedSourceFiles({ runs, metadata }),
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
    { sourceCode, experience }: Analysis,
    planning: PlanningState,
  ): Pick<MigrationSessionState, "codeChanges" | "configurationChanges"> {
    if (planning.status === "unavailable") {
      return { codeChanges: [], configurationChanges: [] };
    }
    const { stages } = planning.plans[planning.selected];
    const changes = new Map(sourceCode.changes.map((change) => [change.id, change]));
    const usages = new Map<string | undefined, (typeof sourceCode.usages)[number][]>();
    for (const usage of sourceCode.usages) {
      usages.set(usage.changeId, [...(usages.get(usage.changeId) ?? []), usage]);
    }
    const review = (change: CodeChange, worksOnSource: boolean, waitsForStage?: number): ReviewedChange => ({
      ...assessChange(change, usages.get(change.id) ?? [], sourceCode.links, experience),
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
      // The project was changed for this stop; it stays the first one until the person continues from it.
      // If Claude changed the declarations to the stop already, the plan starts there anyway.
      ...(this.heldStop && source.version?.text === this.heldStop.from.text ? { firstStop: this.heldStop.stop } : {}),
    });
    const { experience: _, ...visible } = analysis;
    const state: MigrationSessionState = {
      ...visible,
      source,
      ...(this.target
        ? { target: this.dependencies.assessor.assess(this.target, source.version, analysis.localRuntimes) }
        : {}),
      planning,
      ...this.reviewChanges(analysis, planning),
      ...(this.validation ? { validation: this.validation } : {}),
      ...(this.lint ? { lint: this.lint } : {}),
      ...(this.changedTests ? { changedTests: this.changedTests } : {}),
    };
    const { target } = this.validationStage(state);
    const baseline = target && this.currentBaseline(target.text);
    this.current = baseline ? { ...state, baseline } : state;
    for (const listener of this.listeners) {
      listener(this.current);
    }
    return this.current;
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

function describeNew({ results, comparedWith }: ValidationReport): string {
  return comparedWith === undefined
    ? ""
    : ` New failures since the check before the migration: ${results.filter((item) => item.comparison === "new-failure").length}.`;
}

/** Files that still have exactly the content that the run wrote. */
async function findUnchanged(files: WorkspaceReader, run: MigrationRun): Promise<ReadonlySet<string>> {
  const unchanged = new Set<string>();
  for (const { path, afterHash, restored } of run.files) {
    try {
      if (!restored && hashBytes(await files.readBytes(path, MAX_SNAPSHOT_BYTES)) === afterHash) {
        unchanged.add(path);
      }
    } catch (error) {
      if (!(error instanceof WorkspaceAccessError)) {
        throw error;
      }
    }
  }
  return unchanged;
}
