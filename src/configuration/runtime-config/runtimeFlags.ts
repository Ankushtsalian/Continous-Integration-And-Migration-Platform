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

  const words = wordsOf(command);
  words.forEach((word, index) => {
    if (isNode(word)) {
      flags.push(...flagNames(words.slice(index + 1)));
    }
  });
  return unique(flags);
}

/**
 * Finds commands of `node` itself, such as `debug` in `node debug app.js`: a plain word after
 * the options. A script such as `app.js` or `./server` has a dot or a slash.
 */
export function findNodeCommands(command: string): string[] {
  const words = wordsOf(command);
  return unique(
    words.flatMap((word, index) => {
      if (!isNode(word)) {
        return [];
      }
      const rest = words.slice(index + 1);
      const options = flagNames(rest);
      // Options with a value use one more word each. Counted as flagNames reads them.
      let position = 0;
      for (const name of options) {
        position += FLAGS_WITH_VALUE.has(name) && rest[position] === name ? 2 : 1;
      }
      const next = rest[position];
      return next !== undefined && /^[a-z][a-z-]*$/.test(next) ? [next] : [];
    }),
  );
}

/** Exec form (`["node", "--flag"]`) becomes plain words; command separators become their own words. */
function wordsOf(command: string): string[] {
  return (command.trim().startsWith("[") ? command.replace(/[[\]",]/g, " ") : command)
    .replace(/&&|\|\||[;|&()]/g, " ; ")
    .split(/\s+/)
    .map((word) => word.replace(/^["'\\]+|["'\\]+$/g, ""));
}

function isNode(word: string): boolean {
  return /(?:^|[\\/])node(?:\.exe)?$/.test(word);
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
