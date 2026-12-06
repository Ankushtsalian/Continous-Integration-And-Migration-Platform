import path from "node:path";
import type { ProjectLinks } from "../models/sourceAnalysis";
import { byText } from "../utils/guards";
import type { ModuleExports } from "./parser/moduleExports";
import { isRelative, type ApiReference } from "./parser/nodeApiResolver";

/** What other files need to know about a file. Holds no source text. */
export interface FileLinks {
  readonly hash: string;
  /** Relative names of the files that it loads, as written. */
  readonly specifiers: readonly string[];
  readonly exports?: ModuleExports;
}

/** A Node.js API that a file reaches through other files of the project. */
export interface PassedOnReference {
  readonly module: string;
  readonly path: readonly string[];
  /** The files on the way. The change of one of them can make this wrong. */
  readonly files: readonly string[];
  /**
   * The file that names exactly this API to export it. Absent if files only pass on the
   * module, and the API is first named by the file that uses it.
   */
  readonly namedIn?: string;
}

const EXTENSIONS = [".js", ".cjs", ".mjs", ".jsx", ".ts", ".cts", ".mts", ".tsx"];
const TYPESCRIPT_FIRST = [...EXTENSIONS.slice(4), ...EXTENSIONS.slice(0, 4)];
/** TypeScript code can name the file that the compiler will create. */
const COMPILED: Readonly<Record<string, readonly string[]>> = { ".js": [".ts", ".tsx"], ".mjs": [".mts"], ".cjs": [".cts"], ".jsx": [".tsx"] };
const SPECIFIER = /\b(?:from|import|require)\s*\(?\s*["'`](\.\.?(?:\/[^"'`\r\n]*)?)["'`]/g;
const TEST_FILE = /(?:^|\/)(?:tests?|__tests__|specs?|e2e)\/|(?:^|[/._-])(?:test|spec)\.[cm]?[jt]sx?$/i;
const MAX_STEPS = 20;

/** A file that test runners pick up by its name or folder. */
export function isTestFile(file: string): boolean {
  return TEST_FILE.test(file);
}

export function readSpecifiers(text: string): string[] {
  return [...new Set([...text.matchAll(SPECIFIER)].map(([, specifier = ""]) => specifier))];
}

/** Which files of a project load each other, and which Node.js APIs they pass on. */
export class ModuleGraph {
  private readonly importers = new Map<string, Set<string>>();
  private readonly located = new Map<string, string | undefined>();

  public constructor(
    private readonly files: ReadonlyMap<string, FileLinks>,
    /** Only what comes from one of these modules is followed. */
    private readonly modules: ReadonlySet<string>,
  ) {
    for (const [file, { specifiers }] of files) {
      for (const specifier of specifiers) {
        const target = this.locate(file, specifier);
        if (target !== undefined && target !== file) {
          this.importersOf(target).add(file);
        }
      }
    }
  }

  public importersOf(file: string): Set<string> {
    const known = this.importers.get(file) ?? new Set<string>();
    this.importers.set(file, known);
    return known;
  }

  /** Whether the file loads one that passes something on. */
  public usesPassedOn(file: string, specifiers: readonly string[]): boolean {
    return specifiers.some((specifier) => this.files.get(this.locate(file, specifier) ?? "")?.exports !== undefined);
  }

  public hashOf(file: string): string | undefined {
    return this.files.get(file)?.hash;
  }

  /** The Node.js API behind something that `file` loaded from another file of the project. */
  public follow(file: string, reference: ApiReference): PassedOnReference | undefined {
    return isRelative(reference.module) ? (this.resolve(file, reference, MAX_STEPS) ?? undefined) : undefined;
  }

  public describe(): ProjectLinks {
    const tested = new Set([...this.files.keys()].filter(isTestFile));
    for (const file of tested) {
      // The set grows while it is visited, so this reaches everything that tests load.
      for (const specifier of this.files.get(file)?.specifiers ?? []) {
        const target = this.locate(file, specifier);
        if (target !== undefined) {
          tested.add(target);
        }
      }
    }
    return {
      importedBy: new Map([...this.importers].filter(([, users]) => users.size > 0).map(([file, users]) => [file, [...users].sort(byText)])),
      tested,
      hasTests: tested.size > 0,
    };
  }

  /** Null: known to be something else. Undefined: not known. */
  private resolve(from: string, reference: ApiReference, steps: number): PassedOnReference | null | undefined {
    if (!isRelative(reference.module)) {
      return this.modules.has(reference.module) ? { module: reference.module, path: reference.path, files: [] } : undefined;
    }
    const file = this.locate(from, reference.module);
    const exports = file === undefined ? undefined : this.files.get(file)?.exports;
    if (file === undefined || !exports || steps === 0) {
      return undefined;
    }
    const found = this.lookUp(file, exports, reference.path, steps - 1);
    return found && { ...found, files: [file, ...found.files] };
  }

  private lookUp(file: string, exports: ModuleExports, wanted: readonly string[], steps: number): PassedOnReference | null | undefined {
    const [name, ...rest] = wanted;
    const continueAt = (value: ApiReference, remaining: readonly string[]): PassedOnReference | null | undefined => {
      const found = this.resolve(file, { module: value.module, path: [...value.path, ...remaining] }, steps);
      return found && remaining.length === 0 && found.namedIn === undefined ? { ...found, namedIn: file } : found;
    };
    const named = name === undefined ? undefined : exports.names.get(name);
    if (named !== undefined) {
      return named && continueAt(named, rest);
    }
    if (!exports.isModule && name === "default") {
      // A default import gives the whole `module.exports` of a CommonJS file.
      return this.lookUp(file, exports, rest, steps);
    }
    if (exports.whole) {
      return continueAt(exports.whole, wanted);
    }
    if (name === undefined || name === "default") {
      return undefined;
    }
    const found = exports.stars
      .map((star) => this.resolve(file, { module: star.module, path: [...star.path, ...wanted] }, steps))
      .filter((item) => item !== undefined);
    return found.length === 1 ? found[0] : undefined;
  }

  private locate(from: string, specifier: string): string | undefined {
    const isTypeScript = /\.[cm]?tsx?$/i.test(from);
    const target = path.posix.join(from.slice(0, from.lastIndexOf("/") + 1), specifier);
    const key = `${isTypeScript ? "ts" : "js"}:${target}`;
    if (!this.located.has(key)) {
      this.located.set(key, this.find(target, isTypeScript ? TYPESCRIPT_FIRST : EXTENSIONS));
    }
    return this.located.get(key);
  }

  private find(target: string, order: readonly string[]): string | undefined {
    const extension = path.posix.extname(target);
    const candidates = [
      target,
      ...order.map((item) => target + item),
      ...(COMPILED[extension] ?? []).map((item) => target.slice(0, -extension.length) + item),
      ...order.map((item) => path.posix.join(target, `index${item}`)),
    ];
    return candidates.find((candidate) => this.files.has(candidate));
  }
}
