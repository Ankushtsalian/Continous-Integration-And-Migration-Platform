/**
 * Ports of the migration core. Nothing under core/, configuration/, models/ or
 * utils/ may import `vscode`; a CLI can supply its own adapters for these.
 */
import type { LifecyclePhase, LocalRuntimeReport } from "../models/migration";
import type { NodeVersion } from "../models/nodeVersion";
import type { ProjectMetadata } from "../models/projectMetadata";
import type { SourceVersionDetection } from "../models/versionEvidence";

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

export interface LocalRuntimeProbe {
  /** `workspaceRoot` is passed so that executables inside it are never run. */
  probe(workspaceRoot: string, signal?: AbortSignal): Promise<LocalRuntimeReport>;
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
