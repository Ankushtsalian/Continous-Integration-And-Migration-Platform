import type { RuleLevel } from "./migrationRule";

export type RunStatus =
  /** An assistant is working. `tracked` has the files as they were before it started. */
  | "open"
  /** Writing was started and not finished. Found later, it means that the migration was interrupted. */
  | "applying"
  | "applied"
  /** Writing failed, and every file was put back. */
  | "failed"
  | "rolled-back";

/** Stands for the hash of a file that an assistant deleted. */
export const DELETED = "deleted";

export interface TrackedFile {
  /** Workspace-relative path. */
  readonly path: string;
  /** Hash of the file's bytes. */
  readonly beforeHash: string;
}

export interface RunFile extends TrackedFile {
  /** Shows whether someone else changed the file. */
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
  /** See `CodeChange.fixKey`. */
  readonly fixKey?: string;
  /**
   * `verified`: tests that load the file passed on the target version with exactly this change.
   * `failed`: something failed that did not fail before. Another change of the run can be the reason.
   */
  readonly outcome?: "verified" | "failed";
}

export interface RunEvent {
  readonly at: string;
  readonly message: string;
}

/** One application of approved changes, or the work of an assistant. Its snapshot holds the original files. */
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
  /** Present if an assistant made the changes, and not CIMP. */
  readonly author?: "claude";
  /** Only while the run is open: every file that was saved. `files` has those that changed. */
  readonly tracked?: readonly TrackedFile[];
  /** Files that the assistant added. A rollback leaves them alone. */
  readonly created?: readonly string[];
  /** Files that could not be saved, and cannot be rolled back. */
  readonly notSaved?: readonly string[];
  /** What the project's own checks said before the first change. */
  readonly baseline?: ValidationReport;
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
  /** The file had no such problem before the migration, or fewer. */
  readonly isNew?: true;
}

export interface ValidationResult {
  /** The check, such as `test`, or `test@backend` if several packages have one. */
  readonly id: string;
  readonly title: string;
  readonly status: ValidationStatus;
  /** Counts, versions and exit codes. Tool output goes only to the output view. */
  readonly detail: string;
  readonly command?: string;
  readonly durationMs?: number;
  /** The first problems, if the tool names them. */
  readonly problems?: readonly ValidationProblem[];
  /** Compared with the check before the migration. Absent if it did not run then. */
  readonly comparison?: "new-failure" | "failed-before" | "fixed";
}

export interface ValidationReport {
  readonly target: string;
  readonly finishedAt: string;
  /** The runtime that stood for the target. Absent when none is installed. */
  readonly runtime?: string;
  readonly results: readonly ValidationResult[];
  /** When the project was checked before the migration, if it was. */
  readonly comparedWith?: string;
}
