/**
 * Ports of the migration core. Nothing under core/, configuration/, models/ or
 * utils/ may import `vscode`; a CLI can supply its own adapters for these.
 */
import type { MigrationRun, ValidationReport } from "../models/execution";
import type { LocalRuntime, LocalRuntimeReport } from "../models/localRuntime";
import type { LifecyclePhase } from "../models/migration";
import type { MigrationStage, MigrationStrategy, PlanArea, PlanningState } from "../models/migrationPlan";
import type { NodeVersion } from "../models/nodeVersion";
import type { ProjectMetadata } from "../models/projectMetadata";
import type { CodeChange, SourceAnalysis, SourceUsage } from "../models/sourceAnalysis";
import type { FixEvidence, SourceRule } from "../models/sourceRule";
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

export interface FileAnalysis {
  readonly usages: readonly SourceUsage[];
  readonly changes: readonly CodeChange[];
}

export interface SourceAnalyzer {
  analyze(files: WorkspaceFiles, sourceFiles: readonly string[], signal?: AbortSignal): Promise<SourceAnalysis>;
  /** The unsaved text of one file. Undefined if it cannot be parsed. */
  analyzeText(file: string, text: string): Promise<FileAnalysis | undefined>;
}

export interface SyntaxChecker {
  /** Files that are not JavaScript or TypeScript have no errors here. */
  findError(file: string, text: string): Promise<{ readonly line: number } | undefined>;
}

/** Keeps run records and original files outside the project. See SnapshotStore. */
export interface RunStore {
  create(run: MigrationRun, originals: ReadonlyMap<string, Buffer>): Promise<void>;
  save(run: MigrationRun): Promise<void>;
  /** Newest first. */
  list(workspaceRoot: string): Promise<MigrationRun[]>;
  /** Of every workspace, in no order. */
  listAll(): Promise<MigrationRun[]>;
  readOriginal(run: MigrationRun, file: string): Promise<Buffer>;
  /** Deletes the original content of files that the record no longer has. */
  prune(run: MigrationRun, files: readonly string[]): Promise<void>;
  /** Deletes the record and the original files. */
  remove(run: MigrationRun): Promise<void>;
}

export interface ValidationRequest {
  readonly files: WorkspaceFiles;
  readonly metadata: ProjectMetadata;
  readonly sourceCode: SourceAnalysis;
  readonly target: NodeVersion;
  /** Installed runtimes that are the target version. */
  readonly targetRuntimes: readonly LocalRuntime[];
  readonly otherRuntimes: readonly LocalRuntime[];
  readonly stage?: MigrationStage;
  /** Source files that CIMP or an assistant changed and did not restore. */
  readonly changedFiles: readonly string[];
  /** Leaves out everything except the tools and scripts of the project. */
  readonly toolsOnly?: boolean;
  /** Leaves out everything except the tests of the changed files. */
  readonly changedTestsOnly?: boolean;
}

export interface ValidationCheck {
  readonly id: string;
  readonly title: string;
  readonly command?: string;
  /** Runs tools or scripts of the project, which can do anything. */
  readonly startsProjectCode: boolean;
  readonly selectable: boolean;
  readonly recommended: boolean;
}

export interface ValidationHooks {
  readonly signal?: AbortSignal;
  readonly onProgress?: (title: string) => void;
  /** Output of the tools. It must not reach logs or reports. */
  readonly onOutput?: (text: string) => void;
}

export interface ProjectValidation {
  listChecks(request: ValidationRequest): Promise<ValidationCheck[]>;
  /** Runs the selected checks and those that need no selection. Throws if aborted. */
  validate(request: ValidationRequest, selected: readonly string[], hooks?: ValidationHooks): Promise<ValidationReport>;
}

export type { RuleExample } from "../models/sourceRule";

/** Prepares rule packs that a developer wrote. Never runs them. */
export interface RuleCompiler {
  /** The value that a JavaScript or TypeScript file exports. */
  readModule(fileName: string, text: string): Promise<unknown>;
  /** Throws if a source rule cannot be used. */
  verify(rules: readonly SourceRule[]): Promise<void>;
  /** Runs the rule on its examples, on its unchanged code and on variants that CIMP makes of them. */
  checkEvidence(rule: SourceRule): Promise<FixEvidence>;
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
  /**
   * The version that the project was changed to in the current step. The sequential plan stops
   * there first, even if nothing is left to fix, until the person continues from it.
   */
  readonly firstStop?: NodeVersion;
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
