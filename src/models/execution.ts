import type { RuleLevel } from "./migrationRule";

export type RunStatus =
  /** Writing was started and not finished. Found later, it means that the migration was interrupted. */
  | "applying"
  | "applied"
  /** Writing failed, and every file was put back. */
  | "failed"
  | "rolled-back";

export interface RunFile {
  /** Workspace-relative path. */
  readonly path: string;
  /** Hashes of the file's bytes. They show whether someone else changed the file. */
  readonly beforeHash: string;
  readonly afterHash: string;
  readonly restored: boolean;
}

/** An approved change that was part of a run. Holds no source text. */
export interface AppliedChange {
  readonly id: string;
  readonly file: string;
  readonly line: number;
  readonly title: string;
  readonly risk: RuleLevel;
}

export interface RunEvent {
  readonly at: string;
  readonly message: string;
}

/** One application of approved changes. Its snapshot holds the original files. */
export interface MigrationRun {
  readonly id: string;
  readonly workspaceRoot: string;
  readonly createdAt: string;
  readonly source: string;
  readonly target: string;
  readonly status: RunStatus;
  readonly files: readonly RunFile[];
  readonly changes: readonly AppliedChange[];
  readonly events: readonly RunEvent[];
}

export interface FileConflict {
  readonly path: string;
  readonly reason: string;
}

export interface RollbackResult {
  readonly run: MigrationRun;
  readonly restored: readonly string[];
  /** Files that were left alone. */
  readonly conflicts: readonly FileConflict[];
}

export type ValidationStatus = "passed" | "failed" | "warning" | "not-available" | "manual";

/** Where a tool found something. Holds no message, because that could quote source code. */
export interface ValidationProblem {
  readonly code: string;
  readonly file?: string;
  readonly line?: number;
}

export interface ValidationResult {
  readonly title: string;
  readonly status: ValidationStatus;
  /** Counts, versions and exit codes. Tool output goes only to the output view. */
  readonly detail: string;
  readonly command?: string;
  readonly durationMs?: number;
  /** The first problems, if the tool names them. */
  readonly problems?: readonly ValidationProblem[];
}

export interface ValidationReport {
  readonly target: string;
  readonly finishedAt: string;
  /** The runtime that stood for the target. Absent when none is installed. */
  readonly runtime?: string;
  readonly results: readonly ValidationResult[];
}
