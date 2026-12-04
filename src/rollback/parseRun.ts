import type { AppliedChange, MigrationRun, RunEvent, RunFile, RunStatus } from "../models/execution";
import { isRecord } from "../utils/guards";

const STATUSES: readonly RunStatus[] = ["applying", "applied", "failed", "rolled-back"];
const LEVELS = ["low", "medium", "high"] as const;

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
      }),
    ),
    events: list(record, "events").map(
      (item): RunEvent => ({ at: string(item, "at"), message: string(item, "message") }),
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

function invalid(field: string): Error {
  return new Error(`The migration record has an invalid ${field}.`);
}
