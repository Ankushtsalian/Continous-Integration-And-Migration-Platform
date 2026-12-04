import { mkdir, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { Logger, RunStore } from "../core/contracts";
import type { MigrationRun } from "../models/execution";
import { removeFile, removeFlatFolder, replaceFile } from "../utils/atomicFile";
import { byText, errorCode } from "../utils/guards";
import { hashBytes, hashText } from "../utils/hash";
import { parseRun } from "./parseRun";

const RECORD = "run.json";
/** Saving waits mostly for the disk. */
const CONCURRENT_WRITES = 16;

/**
 * Keeps run records and the original files in a folder outside the project:
 * `<storage>/<workspace hash>/<run id>/`. Only this user can read new folders
 * where the operating system supports that.
 */
export class SnapshotStore implements RunStore {
  public constructor(
    private readonly storage: string,
    private readonly logger: Logger,
  ) {}

  /** Saves every original before the record, so a record always has a complete snapshot. */
  public async create(run: MigrationRun, originals: ReadonlyMap<string, Buffer>): Promise<void> {
    const directory = this.directoryOf(run);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const entries = [...run.files, ...(run.tracked ?? [])];
    for (let start = 0; start < entries.length; start += CONCURRENT_WRITES) {
      await Promise.all(
        entries.slice(start, start + CONCURRENT_WRITES).map(async ({ path: file, beforeHash }) => {
          const content = originals.get(file);
          if (!content || hashBytes(content) !== beforeHash) {
            throw new Error(`The snapshot of ${file} is not complete.`);
          }
          await replaceFile(path.join(directory, snapshotName(file)), content);
        }),
      );
    }
    await this.save(run);
  }

  public async save(run: MigrationRun): Promise<void> {
    await replaceFile(path.join(this.directoryOf(run), RECORD), Buffer.from(`${JSON.stringify(run, null, 2)}\n`));
  }

  /** Newest first. */
  public async list(workspaceRoot: string): Promise<MigrationRun[]> {
    return this.read(hashText(workspaceRoot));
  }

  public async listAll(): Promise<MigrationRun[]> {
    const runs: MigrationRun[] = [];
    for (const name of await namesIn(this.storage)) {
      runs.push(...(await this.read(name)));
    }
    return runs;
  }

  private async read(workspace: string): Promise<MigrationRun[]> {
    const directory = path.join(this.storage, workspace);
    const runs: MigrationRun[] = [];
    for (const name of await namesIn(directory)) {
      try {
        const run = parseRun(await readFile(path.join(directory, name, RECORD), "utf8"));
        if (run.id !== name || hashText(run.workspaceRoot) !== workspace) {
          throw new Error("The record belongs to another run.");
        }
        runs.push(run);
      } catch (error) {
        // ENOENT: CIMP stopped while it saved the snapshot, before it changed any file.
        if (errorCode(error) !== "ENOENT") {
          this.logger.log("error", "A migration record was not usable", { run: name, reason: errorCode(error) });
        }
      }
    }
    return runs.sort((left, right) => byText(right.createdAt, left.createdAt) || byText(right.id, left.id));
  }

  public async readOriginal(run: MigrationRun, file: string): Promise<Buffer> {
    const entry = [...run.files, ...(run.tracked ?? [])].find((item) => item.path === file);
    if (!entry) {
      throw new Error(`${file} is not part of this migration.`);
    }
    const content = await readFile(path.join(this.directoryOf(run), snapshotName(file)));
    if (hashBytes(content) !== entry.beforeHash) {
      throw new Error(`The snapshot of ${file} is damaged.`);
    }
    return content;
  }

  public async prune(run: MigrationRun, files: readonly string[]): Promise<void> {
    const directory = this.directoryOf(run);
    for (const file of files) {
      await removeFile(path.join(directory, snapshotName(file)));
    }
  }

  /** The record goes first, so a partly deleted snapshot is never offered for a rollback. */
  public async remove(run: MigrationRun): Promise<void> {
    const directory = this.directoryOf(run);
    await removeFile(path.join(directory, RECORD));
    await removeFlatFolder(directory);
  }

  private directoryOf(run: MigrationRun): string {
    return path.join(this.storage, hashText(run.workspaceRoot), run.id);
  }
}

async function namesIn(directory: string): Promise<string[]> {
  try {
    return await readdir(directory);
  } catch (error) {
    // ENOTDIR: a file that some other program put there.
    if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") {
      return [];
    }
    throw new Error(`The migration history cannot be read (${errorCode(error)}).`, { cause: error });
  }
}

/** A hash, because a path could be too long or contain folders. */
function snapshotName(file: string): string {
  return `${hashText(file)}.original`;
}
