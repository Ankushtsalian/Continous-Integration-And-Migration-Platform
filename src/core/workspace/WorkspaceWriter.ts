import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { removeTemporaryFiles, replaceFile } from "../../utils/atomicFile";
import { unique } from "../../utils/guards";
import { hashBytes } from "../../utils/hash";
import { isWithin, type WorkspaceReader } from "./WorkspaceReader";

export class FileChangedError extends Error {
  public constructor(public readonly file: string) {
    super(`${file} was changed by something other than CIMP.`);
    this.name = "FileChangedError";
  }
}

/**
 * The only way CIMP changes workspace files. It replaces files that exist and
 * have exactly the expected content. The reader enforces the workspace boundary
 * and the secret-file rules for every access.
 */
export class WorkspaceWriter {
  public constructor(private readonly files: WorkspaceReader) {}

  public async replace(relativePath: string, expectedHash: string, content: Uint8Array): Promise<void> {
    const confirm = async (): Promise<void> => {
      if (hashBytes(await this.files.readBytes(relativePath)) !== expectedHash) {
        throw new FileChangedError(relativePath);
      }
    };
    await confirm();
    const absolutePath = path.resolve(this.files.root, relativePath);
    const { mode } = await lstat(absolutePath);
    await replaceFile(absolutePath, content, { mode: mode & 0o777, confirm });
  }

  /** Cleans up after a crash, next to the given files only. */
  public async removeLeftovers(relativePaths: readonly string[]): Promise<void> {
    const directories = relativePaths.map((file) => path.dirname(path.resolve(this.files.root, file)));
    for (const directory of unique(directories)) {
      if (isWithin(this.files.root, directory) && isWithin(this.files.root, await realpath(directory))) {
        await removeTemporaryFiles(directory);
      }
    }
  }
}
