import { randomUUID } from "node:crypto";
import { chmod, mkdir, open, readdir, rename, rm, rmdir } from "node:fs/promises";
import path from "node:path";
import { errorCode } from "./guards";

const RENAME_ATTEMPTS = 6;
const TEMPORARY_NAME = /^\.cimp-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp$/;

/**
 * Replaces a file in one step, so a crash leaves the old or the new content and
 * never a part of it. `confirm` runs last and can still stop the replacement.
 */
export async function replaceFile(
  file: string,
  content: Uint8Array,
  options: { readonly mode?: number; readonly confirm?: () => Promise<void> } = {},
): Promise<void> {
  const temporary = path.join(path.dirname(file), `.cimp-${randomUUID()}.tmp`);
  try {
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(content);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (options.mode !== undefined) {
      await chmod(temporary, options.mode);
    }
    await options.confirm?.();
    await renameWithRetry(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

export async function createFolder(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true });
}

export async function removeFile(file: string): Promise<void> {
  await rm(file, { force: true });
}

/** Deletes the files of a folder, and then the folder. Never follows it into other folders. */
export async function removeFlatFolder(directory: string): Promise<void> {
  for (const name of await readdir(directory)) {
    await rm(path.join(directory, name), { force: true });
  }
  await rmdir(directory);
}

/** Removes what `replaceFile` leaves in a folder if the process ends before it does. */
export async function removeTemporaryFiles(directory: string): Promise<void> {
  for (const name of await readdir(directory)) {
    if (TEMPORARY_NAME.test(name)) {
      await rm(path.join(directory, name), { force: true });
    }
  }
}

/** On Windows, virus scanners and editors can hold a file open for a moment. */
async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      if (attempt === RENAME_ATTEMPTS || !["EPERM", "EACCES", "EBUSY"].includes(errorCode(error))) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 25 * 2 ** attempt));
    }
  }
}
