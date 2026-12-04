import { applyChanges } from "../../codemod/generator/textEdits";
import type { MigrationSessionState, SourceSelection } from "../../models/migration";
import { PLAN_AREAS, type MigrationStrategy, type PlanArea, type PlanningState } from "../../models/migrationPlan";
import type { NodeVersion } from "../../models/nodeVersion";
import type { ChangeDecision, CodeChange, ReviewedChange } from "../../models/sourceAnalysis";
import { byText } from "../../utils/guards";
import { hashText } from "../../utils/hash";
import type {
  LocalRuntimeProbe,
  Logger,
  MigrationPlanner,
  ProjectDiscoverer,
  SourceAnalyzer,
  SourceVersionDetector,
} from "../contracts";
import type { TargetAssessor, VersionInputResult } from "../version-management/TargetAssessor";
import { WorkspaceReader } from "../workspace/WorkspaceReader";

export interface MigrationSessionDependencies {
  readonly discoverer: ProjectDiscoverer;
  readonly detector: SourceVersionDetector;
  readonly runtimeProbe: LocalRuntimeProbe;
  readonly assessor: TargetAssessor;
  readonly planner: MigrationPlanner;
  readonly sourceAnalyzer: SourceAnalyzer;
  readonly logger: Logger;
}

type Analysis = Pick<
  MigrationSessionState,
  "workspaceRoot" | "metadata" | "detection" | "localRuntimes" | "sourceCode"
>;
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
  private sourceOverride: NodeVersion | undefined;
  private target: NodeVersion | undefined;
  private strategy: MigrationStrategy = "direct";
  private scope: readonly PlanArea[] = PLAN_AREAS;
  private readonly decisions = new Map<string, Exclude<ChangeDecision, "pending">>();
  private current: MigrationSessionState | undefined;
  private running: AbortController | undefined;

  public constructor(private readonly dependencies: MigrationSessionDependencies) {}

  public get state(): MigrationSessionState | undefined {
    return this.current;
  }

  public onDidChange(listener: Listener): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  /** Starting a new analysis cancels one that is still running. */
  public async analyze(workspaceRoot: string, signal?: AbortSignal): Promise<MigrationSessionState> {
    this.running?.abort();
    const controller = new AbortController();
    this.running = controller;
    const combined = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
    const { discoverer, detector, runtimeProbe, sourceAnalyzer, logger } = this.dependencies;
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
      combined.throwIfAborted();

      if (this.analysis?.workspaceRoot !== files.root) {
        this.sourceOverride = undefined;
        this.target = undefined;
        this.strategy = "direct";
        this.scope = PLAN_AREAS;
        this.decisions.clear();
      }
      this.analysis = { workspaceRoot: files.root, metadata, detection, localRuntimes, sourceCode };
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

  public setTarget(input: string): VersionInputResult {
    const analysis = this.requireAnalysis();
    const result = this.dependencies.assessor.parseInput(input);
    if (result.ok) {
      this.target = result.version;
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
      this.dependencies.logger.log("info", "Source version overridden", { source: result.version.text });
      this.publish(analysis);
    }
    return result;
  }

  public clearSourceOverride(): void {
    if (this.sourceOverride && this.analysis) {
      this.sourceOverride = undefined;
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
   * Records decisions about changes of the selected plan. It does not edit files.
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

  /** Cancels running work and drops listeners. */
  public dispose(): void {
    this.running?.abort();
    this.listeners.clear();
  }

  private requireAnalysis(): Analysis {
    if (!this.analysis) {
      throw new Error("Analyze a workspace before selecting versions.");
    }
    return this.analysis;
  }

  private requireChange(id: string): CodeChange {
    const reviewed = this.current?.codeChanges.find(({ change }) => change.id === id);
    if (!reviewed) {
      throw new Error("This change is not part of the current plan. Refresh the analysis.");
    }
    return reviewed.change;
  }

  private reviewChanges({ sourceCode }: Analysis, planning: PlanningState): ReviewedChange[] {
    if (planning.status === "unavailable") {
      return [];
    }
    const changes = new Map(sourceCode.changes.map((change) => [change.id, change]));
    return planning.plans[planning.selected].stages
      .flatMap((stage) => stage.codeChanges)
      .flatMap(({ changeId, worksOnSource }) => {
        const change = changes.get(changeId);
        return change ? [{ change, decision: this.decisions.get(changeId) ?? ("pending" as const), worksOnSource }] : [];
      })
      .sort((left, right) => byText(left.change.file, right.change.file) || left.change.line - right.change.line);
  }

  private publish(analysis: Analysis): MigrationSessionState {
    const source = this.selectSource(analysis);
    const planning = this.dependencies.planner.plan({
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
      codeChanges: this.reviewChanges(analysis, planning),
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
    return detection.version ? { version: detection.version, origin: "detected" } : { origin: "none" };
  }
}
