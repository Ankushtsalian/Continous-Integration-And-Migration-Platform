/**
 * Ports of the migration core. Nothing under core/, configuration/, models/ or
 * utils/ may import `vscode`; a CLI can supply its own adapters for these.
 */
import type { LocalRuntimeReport } from "../models/localRuntime";
import type { LifecyclePhase } from "../models/migration";
import type { MigrationStrategy, PlanArea, PlanningState } from "../models/migrationPlan";
import type { NodeVersion } from "../models/nodeVersion";
import type { ProjectMetadata } from "../models/projectMetadata";
import type { SourceAnalysis } from "../models/sourceAnalysis";
import type { SourceVersionDetection, VersionEvidence } from "../models/versionEvidence";

export type LogLevel = "info" | "warn" | "error";

export interface Logger {
  log(level: LogLevel, message: string, fields?: Readonly<Record<string, string | number | boolean>>): void;
}

/** The only way the core reads workspace content. See WorkspaceReader. */
export interface WorkspaceFiles {
  readonly root: string;
  readText(relativePath: string, maxBytes?: number): Promise<string>;
}

export interface ProjectDiscoverer {
  discover(files: WorkspaceFiles, signal?: AbortSignal): Promise<ProjectMetadata>;
}

export interface SourceVersionDetector {
  detect(
    files: WorkspaceFiles,
    metadata: ProjectMetadata,
    localRuntimes: LocalRuntimeReport,
    signal?: AbortSignal,
  ): Promise<SourceVersionDetection>;
}

export interface SourceAnalyzer {
  analyze(files: WorkspaceFiles, sourceFiles: readonly string[], signal?: AbortSignal): Promise<SourceAnalysis>;
}

export interface LocalRuntimeProbe {
  /** `workspaceRoot` is passed so that executables inside it are never run. */
  probe(workspaceRoot: string, signal?: AbortSignal): Promise<LocalRuntimeReport>;
}

export interface PlanRequest {
  readonly source: NodeVersion | undefined;
  readonly target: NodeVersion | undefined;
  readonly strategy: MigrationStrategy;
  readonly scope: readonly PlanArea[];
  readonly metadata: ProjectMetadata;
  readonly evidence: readonly VersionEvidence[];
  readonly localRuntimes: LocalRuntimeReport;
  readonly sourceCode: SourceAnalysis;
}

/** Pure computation over an existing analysis: reads no files and changes nothing. */
export interface MigrationPlanner {
  plan(request: PlanRequest): PlanningState;
}

/** Component versions from one release of a line until the next entry. */
export interface ReleaseComponents {
  readonly since: string;
  readonly abi: string;
  readonly v8: string;
  readonly openssl: string;
  readonly npm: string;
}

export interface ReleaseLine {
  /** `22`, or `0.12` for the pre-4.0 scheme. */
  readonly id: string;
  readonly codename?: string;
  readonly start?: string;
  readonly lts?: string;
  readonly maintenance?: string;
  readonly end?: string;
  readonly releases: readonly string[];
  /** Oldest first; one entry per release in which a component changed. */
  readonly components: readonly ReleaseComponents[];
}

/** Local release facts. Annotates versions; never limits which pairs are allowed. */
export interface ReleaseCatalog {
  readonly retrievedOn: string;
  /** Oldest first. */
  readonly lines: readonly ReleaseLine[];
  lineOf(version: NodeVersion): ReleaseLine | undefined;
  lineByCodename(codename: string): ReleaseLine | undefined;
  lifecycle(line: ReleaseLine, on: Date): LifecyclePhase;
  /** Lines after `from`, up to and including `to`; empty unless `to` is newer. */
  linesBetween(from: NodeVersion, to: NodeVersion): readonly ReleaseLine[];
}
