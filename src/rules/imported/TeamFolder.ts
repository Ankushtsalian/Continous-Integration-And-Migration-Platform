import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { RulePack } from "../../models/migrationRule";
import type { SourceRulePack } from "../../models/sourceRule";
import { removeFile, replaceFile } from "../../utils/atomicFile";
import { byText, errorCode } from "../../utils/guards";
import { hashText } from "../../utils/hash";
import { RulePackError } from "../loader/fields";
import { parsePack } from "../loader/rulePackLoader";

const MAX_BYTES = 2_000_000;
const MAX_FILES = 1_000;

/** A rule pack that somebody in the team shared. Each one has a file of its own. */
export interface TeamFile {
  readonly fileName: string;
  readonly id: string;
  readonly hash: string;
  readonly document: unknown;
  readonly pack: RulePack | SourceRulePack;
  /** When the file last changed, in milliseconds. The newer side wins when both changed. */
  readonly modifiedAt: number;
}

export interface TeamContent {
  readonly files: readonly TeamFile[];
  readonly problems: readonly { readonly fileName: string; readonly reason: string }[];
}

/** The same for a document in the folder and for the copy that CIMP keeps. */
export function hashDocument(document: unknown): string {
  return hashText(JSON.stringify(document));
}

/**
 * A folder that other programs, such as OneDrive, keep the same for everyone in a team.
 * CIMP only sees files. A file can be missing, incomplete or doubled at any time.
 */
export class TeamFolder {
  public constructor(private readonly directory: string) {}

  /** Undefined if the folder cannot be read, which says nothing about its rules. */
  public async read(): Promise<TeamContent | undefined> {
    let names: string[];
    try {
      names = (await readdir(this.directory)).filter((name) => /^[^.~].*\.json$/i.test(name)).sort(byText);
    } catch {
      return undefined;
    }
    const files: TeamFile[] = [];
    const problems: { fileName: string; reason: string }[] = names
      .slice(MAX_FILES)
      .map((fileName) => ({ fileName, reason: `CIMP reads at most ${MAX_FILES} files.` }));
    for (const fileName of names.slice(0, MAX_FILES)) {
      try {
        const file = path.join(this.directory, fileName);
        const information = await stat(file);
        if (!information.isFile() || information.size > MAX_BYTES) {
          throw new RulePackError(`It is not a file of at most ${MAX_BYTES / 1_000_000} MB.`);
        }
        const document = JSON.parse((await readFile(file, "utf8")).replace(/^﻿/, "")) as unknown;
        const pack = parsePack(document);
        files.push({ fileName, id: pack.id, hash: hashDocument(document), document, pack, modifiedAt: information.mtimeMs });
      } catch (error) {
        problems.push({
          fileName,
          reason:
            error instanceof RulePackError
              ? error.message
              : error instanceof SyntaxError
                ? "It is not valid JSON."
                : `It cannot be read (${errorCode(error)}).`,
        });
      }
    }
    return { files, problems };
  }

  /** Takes a pack out of the folder. */
  public async remove(file: TeamFile): Promise<void> {
    await removeFile(path.join(this.directory, path.basename(file.fileName)));
  }

  /** Writes a pack, which takes the place of all given files. */
  public async write(id: string, document: unknown, replaces: readonly TeamFile[]): Promise<void> {
    // A file of another pack, such as an older name of the same fix, does not lend its name.
    const own = replaces.find((file) => file.id === id);
    const others = replaces.filter((file) => file !== own);
    const name = id.replace(/[^\w.-]+/g, "_").replace(/^\.+/, "").slice(0, 80);
    const fileName = own?.fileName ?? `${name}-${hashText(id).slice(0, 8)}.json`;
    // Readable for the group, because the folder itself decides who can open it.
    await replaceFile(path.join(this.directory, fileName), Buffer.from(`${JSON.stringify(document, null, 2)}\n`), { mode: 0o664 });
    for (const other of others) {
      await removeFile(path.join(this.directory, other.fileName));
    }
  }
}
