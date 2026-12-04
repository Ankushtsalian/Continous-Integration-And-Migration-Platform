import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { RulePack } from "../../models/migrationRule";
import { byText, errorCode } from "../../utils/guards";
import { parseRulePack, RulePackError } from "./rulePackParser";

/**
 * Loads every JSON rule pack in a folder tree, so adding a file adds its rules.
 * The `releases` folder holds the release catalog, which is not a rule pack.
 */
export async function loadRulePacks(directory: string): Promise<RulePack[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => path.join(entry.parentPath ?? entry.path, entry.name))
    .filter((file) => path.relative(directory, file).split(path.sep)[0] !== "releases")
    .sort(byText);
  return Promise.all(files.map(loadRulePack));
}

export async function loadRulePack(file: string): Promise<RulePack> {
  try {
    return parseRulePack(JSON.parse(await readFile(file, "utf8")));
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
