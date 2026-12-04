import { mkdir, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { Logger } from "../../core/contracts";
import { removeFile, replaceFile } from "../../utils/atomicFile";
import { asRecord, byText, errorCode } from "../../utils/guards";
import { hashText } from "../../utils/hash";

/** A rule pack as it was imported. The document is checked again every time it is loaded. */
export interface StoredPack {
  readonly id: string;
  readonly importedAt: string;
  /** Name of the imported file, without its folder. */
  readonly fileName: string;
  readonly document: unknown;
}

/**
 * Keeps copies of imported rule packs outside every project. A copy stays the
 * same when the original file is edited, moved or deleted.
 */
export class ImportedPackStore {
  public constructor(
    private readonly directory: string,
    private readonly logger: Logger,
  ) {}

  public async list(): Promise<StoredPack[]> {
    let names: string[];
    try {
      names = await readdir(this.directory);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") {
        this.logger.log("error", "Imported rule packs cannot be read", { reason: errorCode(error) });
      }
      return [];
    }
    const packs: StoredPack[] = [];
    for (const name of names.filter((item) => item.endsWith(".json"))) {
      try {
        const { id, importedAt, fileName, document } = asRecord(
          JSON.parse(await readFile(path.join(this.directory, name), "utf8")),
        );
        if (typeof id !== "string" || typeof importedAt !== "string" || typeof fileName !== "string") {
          throw new Error("The record is not complete.");
        }
        packs.push({ id, importedAt, fileName, document });
      } catch (error) {
        this.logger.log("error", "An imported rule pack is damaged and was not loaded", {
          file: name,
          reason: errorCode(error),
        });
      }
    }
    return packs.sort((left, right) => byText(left.importedAt, right.importedAt) || byText(left.id, right.id));
  }

  public async save(pack: StoredPack): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await replaceFile(this.fileOf(pack.id), Buffer.from(`${JSON.stringify(pack, null, 2)}\n`));
  }

  public async remove(id: string): Promise<void> {
    await removeFile(this.fileOf(id));
  }

  private fileOf(id: string): string {
    return path.join(this.directory, `${hashText(id)}.json`);
  }
}
