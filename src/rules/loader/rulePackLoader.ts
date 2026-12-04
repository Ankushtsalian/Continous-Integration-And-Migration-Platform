import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { RulePack } from "../../models/migrationRule";
import type { SourceRulePack } from "../../models/sourceRule";
import { byText, errorCode } from "../../utils/guards";
import { RulePackError } from "./fields";
import { parseRulePack } from "./rulePackParser";
import { isSourceRulePack, parseSourceRulePack } from "./sourceRuleParser";

export interface Knowledge {
  readonly packs: readonly RulePack[];
  readonly sourcePacks: readonly SourceRulePack[];
}

/**
 * Loads every JSON rule pack in a folder tree, so adding a file adds its rules.
 * The `releases` folder holds the release catalog, which is not a rule pack.
 */
export async function loadKnowledge(directory: string): Promise<Knowledge> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => path.join(entry.parentPath ?? entry.path, entry.name))
    .filter((file) => path.relative(directory, file).split(path.sep)[0] !== "releases")
    .sort(byText);
  const packs: RulePack[] = [];
  const sourcePacks: SourceRulePack[] = [];
  for (const pack of await Promise.all(files.map(loadRulePack))) {
    if ("coverage" in pack) {
      packs.push(pack);
    } else {
      sourcePacks.push(pack);
    }
  }
  return { packs, sourcePacks };
}

export function parsePack(document: unknown): RulePack | SourceRulePack {
  return isSourceRulePack(document) ? parseSourceRulePack(document) : parseRulePack(document);
}

export async function loadRulePack(file: string): Promise<RulePack | SourceRulePack> {
  try {
    return parsePack(JSON.parse(await readFile(file, "utf8")));
  } catch (error) {
    const reason =
      error instanceof RulePackError
        ? error.message
        : error instanceof SyntaxError
          ? "It is not valid JSON."
          : `It cannot be read (${errorCode(error)}).`;
    throw new RulePackError(`${path.basename(file)}: ${reason}`, { cause: error });
  }
}
