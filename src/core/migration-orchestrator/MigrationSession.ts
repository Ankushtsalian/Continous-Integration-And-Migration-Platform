import type { MigrationSessionState, SourceSelection } from "../../models/migration";
import { PLAN_AREAS, type MigrationStrategy, type PlanArea } from "../../models/migrationPlan";
import type { NodeVersion } from "../../models/nodeVersion";
import type {
  LocalRuntimeProbe,
  Logger,
  MigrationPlanner,
  ProjectDiscoverer,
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
  readonly logger: Logger;
}

type Analysis = Pick<MigrationSessionState, "workspaceRoot" | "metadata" | "detection" | "localRuntimes">;
type Listener = (state: MigrationSessionState | undefined) => void;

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
    const { discoverer, detector, runtimeProbe, logger } = this.dependencies;
    const startedAt = performance.now();

    try {
      combined.throwIfAborted();
      const files = await WorkspaceReader.open(workspaceRoot);
      const [metadata, localRuntimes] = await Promise.all([
        discoverer.discover(files, combined),
        runtimeProbe.probe(files.root, combined),
      ]);
      const detection = await detector.detect(files, metadata, localRuntimes, combined);
      combined.throwIfAborted();

      if (this.analysis?.workspaceRoot !== files.root) {
        this.sourceOverride = undefined;
        this.target = undefined;
        this.strategy = "direct";
        this.scope = PLAN_AREAS;
      }
      this.analysis = { workspaceRoot: files.root, metadata, detection, localRuntimes };
      for (const warning of [...metadata.warnings, ...detection.warnings, ...localRuntimes.warnings]) {
        logger.log("warn", warning);
      }
      logger.log("info", "Analysis complete", {
        files: metadata.scannedFileCount,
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

  private publish(analysis: Analysis): MigrationSessionState {
    const source = this.selectSource(analysis);
    const state: MigrationSessionState = {
      ...analysis,
      source,
      ...(this.target
        ? { target: this.dependencies.assessor.assess(this.target, source.version, analysis.localRuntimes) }
        : {}),
      planning: this.dependencies.planner.plan({
        source: source.version,
        target: this.target,
        strategy: this.strategy,
        scope: this.scope,
        metadata: analysis.metadata,
        evidence: analysis.detection.evidence,
        localRuntimes: analysis.localRuntimes,
      }),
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
