import { unique } from "../../utils/guards";

/** Node.js options whose value is a separate argument. */
const FLAGS_WITH_VALUE = new Set([
  "-r",
  "--require",
  "--import",
  "--loader",
  "--experimental-loader",
  "-C",
  "--conditions",
]);
/** After these, the remaining arguments are code or script input. */
const FLAGS_ENDING_OPTIONS = new Set(["-e", "--eval", "-p", "--print", "-pe", "--"]);

/**
 * Finds flags passed to `node` or through NODE_OPTIONS in a shell command.
 * Returns flag names only, because values can contain secrets.
 */
export function findRuntimeFlags(command: string): string[] {
  const flags: string[] = [];

  for (const match of command.matchAll(/NODE_OPTIONS[= ]\s*(?:\\?"([^"]*?)\\?"|'([^']*)'|(\S+))/g)) {
    flags.push(...flagNames((match[1] ?? match[2] ?? match[3] ?? "").split(/\s+/)));
  }

  // Exec form (`["node", "--flag"]`) becomes plain words; command separators become their own words.
  const words = (command.trim().startsWith("[") ? command.replace(/[[\]",]/g, " ") : command)
    .replace(/&&|\|\||[;|&()]/g, " ; ")
    .split(/\s+/)
    .map((word) => word.replace(/^["'\\]+|["'\\]+$/g, ""));
  words.forEach((word, index) => {
    if (/(?:^|[\\/])node(?:\.exe)?$/.test(word)) {
      flags.push(...flagNames(words.slice(index + 1)));
    }
  });
  return unique(flags);
}

/** Reads leading options and stops at the first word that is not one. */
function flagNames(words: readonly string[]): string[] {
  const flags: string[] = [];
  for (let index = 0; index < words.length; index += 1) {
    const name = /^(?:--[a-z][\w-]*|-[A-Za-z]+)/.exec(words[index] ?? "")?.[0];
    if (name === undefined || FLAGS_ENDING_OPTIONS.has(name)) {
      break;
    }
    flags.push(name);
    if (FLAGS_WITH_VALUE.has(name) && words[index] === name) {
      index += 1;
    }
  }
  return flags;
}
