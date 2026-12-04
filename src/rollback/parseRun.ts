import type {
  AppliedChange,
  MigrationRun,
  RunEvent,
  RunFile,
  RunStatus,
  TrackedFile,
  ValidationProblem,
  ValidationReport,
  ValidationResult,
  ValidationStatus,
} from "../models/execution";
import { isRecord } from "../utils/guards";

const STATUSES: readonly RunStatus[] = ["open", "applying", "applied", "failed", "rolled-back"];
const LEVELS = ["low", "medium", "high"] as const;
const RESULTS: readonly ValidationStatus[] = ["passed", "failed", "warning", "not-available", "manual"];

/** Checks a stored record before anything acts on it. A damaged record is an error, never a guess. */
export function parseRun(text: string): MigrationRun {
  const record = object(JSON.parse(text));
  const id = string(record, "id");
  if (!/^[\w-]+$/.test(id)) {
    throw invalid("id");
  }
  return {
    id,
    workspaceRoot: string(record, "workspaceRoot"),
    createdAt: string(record, "createdAt"),
    source: string(record, "source"),
    target: string(record, "target"),
    status: oneOf(record, "status", STATUSES),
    files: list(record, "files").map(
      (item): RunFile => ({
        path: string(item, "path"),
        beforeHash: string(item, "beforeHash"),
        afterHash: string(item, "afterHash"),
        restored: item.restored === true,
      }),
    ),
    changes: list(record, "changes").map(
      (item): AppliedChange => ({
        id: string(item, "id"),
        file: string(item, "file"),
        line: Number(item.line) || 1,
        title: string(item, "title"),
        risk: oneOf(item, "risk", LEVELS),
        ...(item.fixKey === undefined ? {} : { fixKey: string(item, "fixKey") }),
        ...(item.outcome === undefined ? {} : { outcome: oneOf(item, "outcome", ["verified", "failed"] as const) }),
      }),
    ),
    events: list(record, "events").map(
      (item): RunEvent => ({ at: string(item, "at"), message: string(item, "message") }),
    ),
    ...(record.author === undefined ? {} : { author: oneOf(record, "author", ["claude"] as const) }),
    ...(record.tracked === undefined
      ? {}
      : {
          tracked: list(record, "tracked").map(
            (item): TrackedFile => ({ path: string(item, "path"), beforeHash: string(item, "beforeHash") }),
          ),
        }),
    ...(record.created === undefined ? {} : { created: strings(record, "created") }),
    ...(record.notSaved === undefined ? {} : { notSaved: strings(record, "notSaved") }),
    ...(record.baseline === undefined ? {} : { baseline: parseReport(object(record.baseline)) }),
  };
}

function parseReport(record: Record<string, unknown>): ValidationReport {
  return {
    target: string(record, "target"),
    finishedAt: string(record, "finishedAt"),
    ...(record.runtime === undefined ? {} : { runtime: string(record, "runtime") }),
    results: list(record, "results").map(
      (item): ValidationResult => ({
        id: string(item, "id"),
        title: string(item, "title"),
        status: oneOf(item, "status", RESULTS),
        detail: typeof item.detail === "string" ? item.detail : "",
        ...(item.command === undefined ? {} : { command: string(item, "command") }),
        ...(item.problems === undefined
          ? {}
          : {
              problems: list(item, "problems").map(
                (problem): ValidationProblem => ({
                  code: string(problem, "code"),
                  ...(problem.file === undefined ? {} : { file: string(problem, "file") }),
                  ...(typeof problem.line === "number" ? { line: problem.line } : {}),
                }),
              ),
            }),
      }),
    ),
  };
}

function object(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) {
    throw invalid("structure");
  }
  return value;
}

function string(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string" || value === "") {
    throw invalid(key);
  }
  return value;
}

function oneOf<T extends string>(record: Record<string, unknown>, key: string, allowed: readonly T[]): T {
  const value = allowed.find((item) => item === record[key]);
  if (value === undefined) {
    throw invalid(key);
  }
  return value;
}

function list(record: Record<string, unknown>, key: string): Record<string, unknown>[] {
  const value = record[key];
  if (!Array.isArray(value)) {
    throw invalid(key);
  }
  return value.map(object);
}

function strings(record: Record<string, unknown>, key: string): string[] {
  const value = record[key];
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw invalid(key);
  }
  return value;
}

function invalid(field: string): Error {
  return new Error(`The migration record has an invalid ${field}.`);
}
