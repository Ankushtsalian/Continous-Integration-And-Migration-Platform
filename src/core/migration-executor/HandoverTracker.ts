import { randomUUID } from "node:crypto";
import { DELETED, type MigrationRun, type RunFile, type TrackedFile } from "../../models/execution";
import type { ProjectMetadata } from "../../models/projectMetadata";
import { byText, errorCode, unique } from "../../utils/guards";
import { hashBytes } from "../../utils/hash";
import type { Logger, RunStore } from "../contracts";
import { MAX_SNAPSHOT_BYTES, WorkspaceAccessError, type WorkspaceReader } from "../workspace/WorkspaceReader";

const MAX_TOTAL = 200_000_000;
const CONCURRENT_READS = 16;
/** Later edits are probably the developer's own, and a rollback must not undo them. */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Stands for the hash of a file that can no longer be read. It never equals one, so a rollback leaves the file alone. */
const UNREADABLE = "unreadable";

/**
 * Saves the project before an assistant works on it, and finds out what changed, so that
 * its work can be compared and rolled back like a migration of CIMP. It cannot tell who
 * made an edit: everything that changes while the run is open counts.
 */
export class HandoverTracker {
  public constructor(
    private readonly store: RunStore,
    private readonly logger: Logger,
    private readonly now: () => Date = () => new Date(),
  ) {}

  public async start(
    files: WorkspaceReader,
    origin: Pick<MigrationRun, "source" | "target" | "baseline">,
    metadata: ProjectMetadata,
  ): Promise<MigrationRun> {
    const originals = new Map<string, Buffer>();
    const notSaved: string[] = [];
    let total = 0;
    for (const { path, content } of await readAll(files, pathsOf(metadata))) {
      if (typeof content === "string" || total + content.length > MAX_TOTAL) {
        notSaved.push(path);
      } else {
        total += content.length;
        originals.set(path, content);
      }
    }
    const createdAt = this.now().toISOString();
    const run: MigrationRun = {
      id: `${createdAt.replace(/\D/g, "")}-${randomUUID().slice(0, 8)}`,
      workspaceRoot: files.root,
      createdAt,
      ...origin,
      status: "open",
      author: "claude",
      files: [],
      changes: [],
      tracked: [...originals].map(([path, content]) => ({ path, beforeHash: hashBytes(content) })),
      notSaved,
      events: [{ at: createdAt, message: `Saved ${originals.size} files before the handover to Claude Code.` }],
    };
    await this.store.create(run, originals);
    this.logger.log("info", "Project saved before the handover", { run: run.id, files: originals.size, notSaved: notSaved.length });
    return run;
  }

  /** The run with what has changed until now. Ends one that has been open for too long. */
  public async update(files: WorkspaceReader, run: MigrationRun, metadata: ProjectMetadata): Promise<MigrationRun | undefined> {
    if (this.now().getTime() - Date.parse(run.createdAt) > MAX_AGE_MS) {
      return this.finish(files, run, metadata);
    }
    const current = { ...run, ...(await this.findChanges(files, run, metadata)) };
    if (JSON.stringify(current) !== JSON.stringify(run)) {
      await this.store.save(current);
    }
    return current;
  }

  /** Fixes the result, so that later edits are protected. Undefined if nothing changed. */
  public async finish(files: WorkspaceReader, run: MigrationRun, metadata: ProjectMetadata): Promise<MigrationRun | undefined> {
    const { tracked = [], ...rest } = run;
    const { files: changed, created } = await this.findChanges(files, run, metadata);
    if (changed.length === 0 && created.length === 0) {
      await this.store.remove(run);
      return undefined;
    }
    const finished: MigrationRun = {
      ...rest,
      status: "applied",
      files: changed,
      created,
      events: [
        ...run.events,
        {
          at: this.now().toISOString(),
          message: `The handover ended with ${changed.length} changed and ${created.length} new files.`,
        },
      ],
    };
    await this.store.save(finished);
    const kept = new Set(changed.map((file) => file.path));
    await this.store.prune(
      finished,
      tracked.map((file) => file.path).filter((path) => !kept.has(path)),
    );
    return finished;
  }

  private async findChanges(
    files: WorkspaceReader,
    { tracked = [], notSaved = [] }: MigrationRun,
    metadata: ProjectMetadata,
  ): Promise<{ readonly files: readonly RunFile[]; readonly created: readonly string[] }> {
    const before = new Map(tracked.map((file): [string, TrackedFile] => [file.path, file]));
    const changed: RunFile[] = [];
    for (const { path, content } of await readAll(files, [...before.keys()], hashBytes)) {
      const { beforeHash } = before.get(path) as TrackedFile;
      if (content !== beforeHash) {
        changed.push({ path, beforeHash, afterHash: content, restored: false });
      }
    }
    return {
      files: changed,
      created: pathsOf(metadata).filter((path) => !before.has(path) && !notSaved.includes(path)),
    };
  }
}

/** What the analysis reads, and what an assistant can be expected to change. */
function pathsOf({ files, packageDirectories }: ProjectMetadata): string[] {
  return unique([
    ...files.sourceFiles,
    ...files.configurationFiles,
    ...files.runtimeConfigFiles.map((file) => file.path),
    ...files.lockfiles,
    ...packageDirectories.map((directory) => (directory === "" ? "package.json" : `${directory}/package.json`)),
  ]).sort(byText);
}

async function readAll(files: WorkspaceReader, paths: readonly string[]): Promise<{ path: string; content: Buffer | string }[]>;
async function readAll(
  files: WorkspaceReader,
  paths: readonly string[],
  convert: (content: Buffer) => string,
): Promise<{ path: string; content: string }[]>;
async function readAll(
  files: WorkspaceReader,
  paths: readonly string[],
  convert: (content: Buffer) => Buffer | string = (content) => content,
): Promise<{ path: string; content: Buffer | string }[]> {
  const result: { path: string; content: Buffer | string }[] = [];
  for (let start = 0; start < paths.length; start += CONCURRENT_READS) {
    result.push(
      ...(await Promise.all(
        paths.slice(start, start + CONCURRENT_READS).map(async (path) => ({ path, content: await read(files, path, convert) })),
      )),
    );
  }
  return result;
}

async function read(
  files: WorkspaceReader,
  path: string,
  convert: (content: Buffer) => Buffer | string,
): Promise<Buffer | string> {
  try {
    return convert(await files.readBytes(path, MAX_SNAPSHOT_BYTES));
  } catch (error) {
    if (!(error instanceof WorkspaceAccessError)) {
      throw error;
    }
    return errorCode(error.cause) === "ENOENT" ? DELETED : UNREADABLE;
  }
}
