import type { SourceMatch, SourceRule } from "../models/sourceRule";

/** Modules that code can also reach through a global variable, without naming the module. */
const GLOBAL_MODULES: ReadonlySet<string> = new Set(["global", "buffer", "process"]);

/** Modules with members that rules are about. A file can pass these on to other files. */
export function passableModules(rules: readonly SourceRule[]): ReadonlySet<string> {
  return new Set(rules.flatMap(({ patterns }) => patterns.flatMap(({ match }) => (match.kind === "member" ? [match.module] : []))));
}

/**
 * Creates a quick test for whether a file can pass on one of the modules. `Buffer` is the
 * only global variable for which that is usual.
 */
export function createExportFilter(modules: ReadonlySet<string>): (text: string) => boolean {
  const names = [...modules].map((name) => name.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")).join("|");
  const loaded = new RegExp(`["'\`](?:node:)?(?:${names || "(?!)"})(?:/[\\w/]+)?["'\`]`);
  return (text) => /\bexports?\b/.test(text) && (loaded.test(text) || /[{,=:]\s*Buffer\s*(?:[,;}\r\n]|$)/.test(text));
}

/**
 * Creates a quick test for whether a file can match any rule, so that most files need no parsing.
 * A member of a module needs both the name of the module and the name of the member.
 */
export function createSourceFilter(rules: readonly SourceRule[]): (text: string) => boolean {
  const alone = new Set<string>();
  const byModule = new Map<string, Set<string>>();
  let folderImports = false;
  const addMatch = (match: SourceMatch): void => {
    switch (match.kind) {
      case "member": {
        const words = GLOBAL_MODULES.has(match.module)
          ? alone
          : (byModule.get(match.module) ?? byModule.set(match.module, new Set()).get(match.module));
        match.names.forEach((name) => words?.add(name.slice(name.lastIndexOf(".") + 1)));
        break;
      }
      case "module":
      case "property":
        match.names.forEach((name) => alone.add(name));
        break;
      case "string":
        match.values.forEach((value) => alone.add(value));
        break;
      case "import-assertion":
        alone.add("assert");
        break;
      case "folder-import":
        folderImports = true;
        break;
    }
  };
  rules.forEach((rule) => rule.patterns.forEach((pattern) => addMatch(pattern.match)));

  const anywhere = anyOf(alone);
  const members = [...byModule].map(([module, names]) => ({ module, names: anyOf(names) }));
  return (text) =>
    anywhere.test(text) ||
    (folderImports && FOLDER_IMPORT_TEXT.test(text)) ||
    members.some(({ module, names }) => text.includes(module) && names.test(text));
}

/** A quoted name of a package that ends with a slash, such as "pkg/lib/". Parsing decides whether it is imported. */
const FOLDER_IMPORT_TEXT = /["'`][@#\w][^"'`\s]*\/["'`]/;

/** A package or a subpath import, and not a file of the project, a URL or a built-in module. */
export function isFolderImport(specifier: string): boolean {
  return /^[@#\w][^\s:]*\/$/.test(specifier);
}

function anyOf(words: ReadonlySet<string>): RegExp {
  // Whole words only. A word that starts or ends with another character has no boundary there.
  const patterns = [...words].map((word) => {
    const escaped = word.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
    return `${/^\w/.test(word) ? "\\b" : ""}${escaped}${/\w$/.test(word) ? "\\b" : ""}`;
  });
  return patterns.length > 0 ? new RegExp(patterns.join("|")) : /(?!)/;
}
