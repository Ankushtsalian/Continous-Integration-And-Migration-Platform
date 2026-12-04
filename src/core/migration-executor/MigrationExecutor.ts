import { randomUUID } from "node:crypto";
import { applyChanges } from "../../codemod/generator/textEdits";
import {
  DELETED,
  type FileConflict,
  type MigrationRun,
  type RollbackResult,
  type RunFile,
  type RunStatus,
} from "../../models/execution";
import type { CodeChange } from "../../models/sourceAnalysis";
import { byText, errorCode } from "../../utils/guards";
import { hashBytes, hashText } from "../../utils/hash";
import type { Logger, RunStore, SyntaxChecker } from "../contracts";
import { decodeText, encodeLike } from "../workspace/textEncoding";
import { MAX_SNAPSHOT_BYTES, WorkspaceAccessError, type WorkspaceReader } from "../workspace/WorkspaceReader";
import { FileChangedError, WorkspaceWriter } from "../workspace/WorkspaceWriter";

interface PreparedFile {
  readonly path: string;
  readonly original: Buffer;
  readonly content: Buffer;
}

type FileState = "original" | "migrated" | "conflict";

/**
 * Writes approved changes and takes them back. The state of a file always comes
 * from comparing its content with the recorded hashes, so it is right even after
 * a crash, and a file that someone else edited is never overwritten.
 */
export class MigrationExecutor {
  public constructor(
    private readonly store: RunStore,
    private readonly syntax: SyntaxChecker,
    private readonly logger: Logger,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * Applies the changes of all files, or of none. Throws before any file is
   * touched if one cannot be changed safely. If writing fails, the returned run
   * is `failed`, or `applying` if a file could not be put back.
   */
  public async apply(
    files: WorkspaceReader,
    origin: Pick<MigrationRun, "source" | "target" | "baseline">,
    changes: readonly CodeChange[],
  ): Promise<MigrationRun> {
    const interrupted = (await this.store.list(files.root)).some((run) => run.status === "applying");
    if (interrupted) {
      throw new Error("An earlier migration was interrupted. Recover it first.");
    }
    const prepared = await this.prepare(files, changes);
    const createdAt = this.now().toISOString();
    let run: MigrationRun = {
      id: `${createdAt.replace(/\D/g, "")}-${randomUUID().slice(0, 8)}`,
      workspaceRoot: files.root,
      createdAt,
      ...origin,
      status: "applying",
      files: prepared.map(({ path, original, content }) => ({
        path,
        beforeHash: hashBytes(original),
        afterHash: hashBytes(content),
        restored: false,
      })),
      changes: changes.map(({ id, file, line, title, risk, fixKey }) => ({
        id,
        file,
        line,
        title,
        risk,
        ...(fixKey === undefined ? {} : { fixKey }),
      })),
      events: [{ at: createdAt, message: `Saved the original content of ${prepared.length} files.` }],
    };
    await this.store.create(run, new Map(prepared.map((file) => [file.path, file.original])));

    const writer = new WorkspaceWriter(files);
    try {
      for (const { path, original, content } of prepared) {
        await writer.replace(path, hashBytes(original), content);
        run = this.record(run, `Changed ${path}.`);
      }
    } catch (error) {
      return this.undo(files, this.record(run, `Stopped: ${explain(error)}`));
    }
    run = this.record(run, "All approved changes were written.", "applied");
    await this.store.save(run);
    this.logger.log("info", "Approved changes applied", { run: run.id, files: prepared.length, changes: changes.length });
    return run;
  }

  /** Files that `rollback` would have to leave alone. */
  public async findConflicts(files: WorkspaceReader, run: MigrationRun, paths: readonly string[] = allPaths(run)): Promise<FileConflict[]> {
    const conflicts: FileConflict[] = [];
    for (const file of selectFiles(run, paths)) {
      const state = await this.stateOf(files, run, file);
      if (state.kind === "conflict") {
        conflicts.push({ path: file.path, reason: state.reason });
      }
    }
    return conflicts;
  }

  /** Restores the original content of all or of the given files, except those that changed since. */
  public async rollback(files: WorkspaceReader, run: MigrationRun, paths: readonly string[] = allPaths(run)): Promise<RollbackResult> {
    const writer = new WorkspaceWriter(files);
    const restored: string[] = [];
    const conflicts: FileConflict[] = [];
    let current = run;
    for (const file of selectFiles(run, paths)) {
      try {
        const state = await this.stateOf(files, run, file);
        if (state.kind === "conflict") {
          conflicts.push({ path: file.path, reason: state.reason });
          continue;
        }
        if (state.kind === "migrated") {
          const original = await this.store.readOriginal(run, file.path);
          await (file.afterHash === DELETED ? writer.restore(file.path, original) : writer.replace(file.path, file.afterHash, original));
        }
        restored.push(file.path);
      } catch (error) {
        conflicts.push({ path: file.path, reason: explain(error) });
      }
    }
    if (run.status === "applying") {
      await this.cleanUp(files, run);
    }
    const done = new Set(restored);
    current = { ...current, files: current.files.map((file) => (done.has(file.path) ? { ...file, restored: true } : file)) };
    for (const path of restored) {
      current = this.record(current, `Restored ${path}.`);
    }
    for (const { path, reason } of conflicts) {
      current = this.record(current, `Did not restore ${path}: ${reason}`);
    }
    if (current.files.every((file) => file.restored)) {
      current = { ...current, status: "rolled-back" };
    }
    await this.store.save(current);
    this.logger.log(conflicts.length > 0 ? "warn" : "info", "Rollback finished", {
      run: run.id,
      restored: restored.length,
      conflicts: conflicts.length,
    });
    return { run: current, restored, conflicts };
  }

  /** Ends an interrupted run without touching files. It can still be rolled back later. */
  public async keep(files: WorkspaceReader, run: MigrationRun): Promise<MigrationRun> {
    if (run.status !== "applying") {
      throw new Error("This migration was not interrupted.");
    }
    await this.cleanUp(files, run);
    const kept = this.record(run, "Kept the files as they were after the interruption.", "applied");
    await this.store.save(kept);
    return kept;
  }

  private async cleanUp(files: WorkspaceReader, run: MigrationRun): Promise<void> {
    try {
      await new WorkspaceWriter(files).removeLeftovers(run.files.map((file) => file.path));
    } catch (error) {
      // The files themselves are in order. Only a hidden temporary file may remain.
      this.logger.log("warn", "Temporary files could not be removed", { run: run.id, reason: errorCode(error) });
    }
  }

  /** Checks and computes everything in memory, so most problems appear before the first write. */
  private async prepare(files: WorkspaceReader, changes: readonly CodeChange[]): Promise<PreparedFile[]> {
    if (changes.length === 0) {
      throw new Error("There is no approved change to apply.");
    }
    const byFile = new Map<string, CodeChange[]>();
    for (const change of changes) {
      byFile.set(change.file, [...(byFile.get(change.file) ?? []), change]);
    }
    for (const { file, hash } of changes.flatMap((change) => change.reliesOn ?? [])) {
      if (hashText(decodeText(await files.readBytes(file))) !== hash) {
        throw new Error(`${file} has changed since the analysis, and a change relies on it. Refresh the analysis first.`);
      }
    }
    const prepared: PreparedFile[] = [];
    for (const [path, own] of [...byFile].sort(([left], [right]) => byText(left, right))) {
      const original = await files.readBytes(path);
      const text = decodeText(original);
      if (own.some((change) => change.fileHash !== hashText(text))) {
        throw new Error(`${path} has changed since the analysis. Refresh the analysis first.`);
      }
      const proposed = applyChanges(text, own);
      const content = encodeLike(original, proposed);
      if (!content) {
        throw new Error(`${path} is not encoded as UTF-8 or UTF-16. Reject its changes and make them by hand.`);
      }
      if (await this.syntax.findError(path, proposed)) {
        throw new Error(`The approved changes do not give valid code in ${path}. Reject one of them.`);
      }
      prepared.push({ path, original, content });
    }
    return prepared;
  }

  private async undo(files: WorkspaceReader, run: MigrationRun): Promise<MigrationRun> {
    this.logger.log("error", "Applying changes failed", { run: run.id, reason: run.events.at(-1)?.message ?? "" });
    const writer = new WorkspaceWriter(files);
    let current = run;
    let complete = true;
    for (const file of run.files) {
      try {
        // A file that was not written yet, or that someone else edited, is not CIMP's to restore.
        if (hashBytes(await files.readBytes(file.path)) === file.afterHash) {
          await writer.replace(file.path, file.afterHash, await this.store.readOriginal(run, file.path));
          current = this.record(current, `Put back ${file.path}.`);
        }
      } catch (error) {
        complete = false;
        current = this.record(current, `Could not put back ${file.path}: ${explain(error)}`);
      }
    }
    if (complete) {
      current = { ...current, status: "failed", files: current.files.map((file) => ({ ...file, restored: true })) };
    }
    await this.store.save(current);
    return current;
  }

  private async stateOf(
    files: WorkspaceReader,
    run: MigrationRun,
    file: RunFile,
  ): Promise<{ readonly kind: Exclude<FileState, "conflict"> } | { readonly kind: "conflict"; readonly reason: string }> {
    let hash: string;
    try {
      hash = hashBytes(await files.readBytes(file.path, MAX_SNAPSHOT_BYTES));
    } catch (error) {
      if (file.afterHash === DELETED && error instanceof WorkspaceAccessError && errorCode(error.cause) === "ENOENT") {
        return { kind: "migrated" };
      }
      return { kind: "conflict", reason: explain(error) };
    }
    if (hash === file.beforeHash) {
      return { kind: "original" };
    }
    if (hash === file.afterHash) {
      return { kind: "migrated" };
    }
    const runs = await this.store.list(run.workspaceRoot);
    const later = runs.some(
      (other) =>
        other.createdAt > run.createdAt &&
        other.files.some((item) => item.path === file.path && item.afterHash === hash && !item.restored),
    );
    return {
      kind: "conflict",
      reason: later
        ? "A later migration changed this file. Roll that one back first."
        : "The file was edited after the migration.",
    };
  }

  private record(run: MigrationRun, message: string, status: RunStatus = run.status): MigrationRun {
    return { ...run, status, events: [...run.events, { at: this.now().toISOString(), message }] };
  }
}

function allPaths(run: MigrationRun): string[] {
  return run.files.filter((file) => !file.restored).map((file) => file.path);
}

function selectFiles(run: MigrationRun, paths: readonly string[]): RunFile[] {
  return paths.map((path) => {
    const file = run.files.find((item) => item.path === path);
    if (!file) {
      throw new Error(`${path} is not part of this migration.`);
    }
    return file;
  });
}

/** Messages of these errors name paths only. Others could contain anything. */
function explain(error: unknown): string {
  if (error instanceof WorkspaceAccessError || error instanceof FileChangedError) {
    return error.message;
  }
  const code = errorCode(error);
  return code === "unknown error" && error instanceof Error ? error.message : `The file system reported ${code}.`;
}
