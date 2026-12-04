import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import { errorCode } from "../../utils/guards";
import type { WorkspaceFiles } from "../contracts";
import { isSecretPath } from "./secretFiles";
import { decodeText } from "./textEncoding";

export type WorkspaceAccessCode =
  | "invalid-root"
  | "outside-workspace"
  | "secret-file"
  | "not-a-regular-file"
  | "too-large"
  | "unreadable";

/** Messages name the path and the reason only; they never include file content. */
export class WorkspaceAccessError extends Error {
  public constructor(
    public readonly code: WorkspaceAccessCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "WorkspaceAccessError";
  }
}

const DEFAULT_MAX_BYTES = 1_000_000;
/** For files that are saved and put back, such as lockfiles. They are not parsed. */
export const MAX_SNAPSHOT_BYTES = 20_000_000;

/**
 * Read-only access to one workspace. Every content read in the core passes
 * through here, so the boundary and secret-file rules are enforced in one place.
 */
export class WorkspaceReader implements WorkspaceFiles {
  private constructor(public readonly root: string) {}

  public static async open(workspaceRoot: string): Promise<WorkspaceReader> {
    if (!path.isAbsolute(workspaceRoot)) {
      throw new WorkspaceAccessError("invalid-root", "Workspace path must be absolute.");
    }
    let root: string;
    let isDirectory: boolean;
    try {
      root = await realpath(workspaceRoot);
      isDirectory = (await lstat(root)).isDirectory();
    } catch (error) {
      throw new WorkspaceAccessError("invalid-root", `Workspace path cannot be opened (${errorCode(error)}).`, {
        cause: error,
      });
    }
    if (!isDirectory) {
      throw new WorkspaceAccessError("invalid-root", "Workspace path is not a directory.");
    }
    return new WorkspaceReader(root);
  }

  public async readText(relativePath: string, maxBytes = DEFAULT_MAX_BYTES): Promise<string> {
    return decodeText(await this.readBytes(relativePath, maxBytes));
  }

  public async readBytes(relativePath: string, maxBytes = DEFAULT_MAX_BYTES): Promise<Buffer> {
    const absolutePath = path.resolve(this.root, relativePath);
    if (!isWithin(this.root, absolutePath)) {
      throw new WorkspaceAccessError("outside-workspace", `${relativePath} is outside the workspace.`);
    }
    if (isSecretPath(path.relative(this.root, absolutePath))) {
      throw new WorkspaceAccessError("secret-file", `${relativePath} may contain secrets and is never read.`);
    }

    try {
      if (!(await lstat(absolutePath)).isFile()) {
        throw new WorkspaceAccessError("not-a-regular-file", `${relativePath} is not a regular file.`);
      }
      // A parent directory may itself be a link, so check the resolved location too.
      const resolvedPath = await realpath(absolutePath);
      if (!isWithin(this.root, resolvedPath)) {
        throw new WorkspaceAccessError("outside-workspace", `${relativePath} resolves outside the workspace.`);
      }
      if (isSecretPath(path.relative(this.root, resolvedPath))) {
        throw new WorkspaceAccessError("secret-file", `${relativePath} resolves to a file that may contain secrets.`);
      }

      const handle = await open(resolvedPath, "r");
      try {
        if ((await handle.stat()).size > maxBytes) {
          throw new WorkspaceAccessError("too-large", `${relativePath} exceeds the ${maxBytes}-byte read limit.`);
        }
        return await handle.readFile();
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (error instanceof WorkspaceAccessError) {
        throw error;
      }
      throw new WorkspaceAccessError("unreadable", `${relativePath} cannot be read (${errorCode(error)}).`, {
        cause: error,
      });
    }
  }
}

export function isWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}
