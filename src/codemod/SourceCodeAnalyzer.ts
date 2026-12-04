import type { FileAnalysis, SourceAnalyzer, WorkspaceFiles } from "../core/contracts";
import { WorkspaceAccessError } from "../core/workspace/WorkspaceReader";
import type { CodeChange, SourceAnalysis, SourceUsage } from "../models/sourceAnalysis";
import type { SourceRule } from "../models/sourceRule";
import { RulePackError } from "../rules/loader/fields";
import { hashText } from "../utils/hash";
import { ModuleGraph, readSpecifiers, type FileLinks } from "./moduleGraph";
import { createExportFilter, createSourceFilter, passableModules } from "./sourceFilter";
import { readExports } from "./parser/moduleExports";
import { isRelative } from "./parser/nodeApiResolver";
import { parseSource } from "./parser/sourceParser";
import { parseHelper } from "./transformer/helperFix";
import { parseTemplate } from "./transformer/expressionTemplate";
import { RuleIndex } from "./transformer/ruleIndex";
import { transformSource, type PassedOnUse, type ProjectContext, type SourceResult } from "./transformer/transformSource";

/** Reading waits mostly for the disk, so a few files are read at the same time. */
const CONCURRENT_READS = 16;

type FileResult = SourceResult | { readonly skipped: string };

interface CachedResult {
  readonly hash: string;
  /** What other files passed on when the result was made, if the file uses that. */
  readonly context: string;
  readonly result: FileResult;
}

interface FileFacts extends FileLinks {
  readonly isRelevant: boolean;
  readonly canExport: boolean;
}

const NO_USE: SourceResult = { usages: [], changes: [] };

/**
 * Parses source files one at a time and yields in between, so the host stays responsive.
 * Results are kept in memory for files whose content does not change.
 */
export class SourceCodeAnalyzer implements SourceAnalyzer {
  private readonly isRelevant: (text: string) => boolean;
  private readonly index: RuleIndex;
  private readonly modules: ReadonlySet<string>;
  private readonly mayPassOn: (text: string) => boolean;
  private facts: ReadonlyMap<string, FileFacts> = new Map();
  /** Of the last analysis. The editor uses it for single files. */
  private graph: ModuleGraph | undefined;
  private cache: ReadonlyMap<string, CachedResult> = new Map();

  public constructor(rules: readonly SourceRule[]) {
    for (const rule of rules) {
      for (const { fix } of rule.patterns) {
        if (fix?.action.kind === "expression" && !parseTemplate(fix.action.template)) {
          throw new RulePackError(`Source rule ${rule.id} has an unsupported template.`);
        }
        const helper = fix?.action.kind === "helper" ? parseHelper(fix.action.code) : undefined;
        if (typeof helper === "string") {
          throw new RulePackError(`Source rule ${rule.id}: ${helper}`);
        }
      }
    }
    this.isRelevant = createSourceFilter(rules);
    this.index = new RuleIndex(rules);
    this.modules = passableModules(rules);
    this.mayPassOn = createExportFilter(this.modules);
  }

  public async analyze(
    files: WorkspaceFiles,
    sourceFiles: readonly string[],
    signal?: AbortSignal,
  ): Promise<SourceAnalysis> {
    const usages: SourceUsage[] = [];
    const changes: CodeChange[] = [];
    const passedOn: PassedOnUse[] = [];
    const skipped = new Map<string, string>();
    const facts = await this.readFacts(files, sourceFiles, skipped, signal);
    const graph = await this.connect(files, facts, signal);
    const context = describeExports(facts);

    const cache = new Map<string, CachedResult>();
    const selected = [...facts].filter(([file, item]) => item.isRelevant || graph.usesPassedOn(file, item.specifiers));
    await inBatches(selected, signal, async ([file, { hash, specifiers }]) => {
      const key = graph.usesPassedOn(file, specifiers) ? context : "";
      const known = this.cache.get(file);
      if (known?.hash === hash && known.context === key) {
        cache.set(file, known);
        return undefined;
      }
      return { file, key, source: await readSource(files, file) };
    }, async (item) => {
      if (!item) {
        return;
      }
      const { file, key, source } = item;
      if ("skipped" in source) {
        skipped.set(file, source.skipped);
        return;
      }
      await new Promise((resolve) => setImmediate(resolve));
      signal?.throwIfAborted();
      const hash = hashText(source.text);
      cache.set(file, { hash, context: key, result: this.transform(file, source.text, hash, graph) });
    });

    // In the order of the files, and not in the order in which they were read.
    for (const [file] of selected) {
      const result = cache.get(file)?.result;
      if (result && "skipped" in result) {
        skipped.set(file, result.skipped);
      } else if (result) {
        usages.push(...result.usages);
        changes.push(...result.changes);
        passedOn.push(...(result.passedOn ?? []));
      }
    }
    // Replaced as a whole, so deleted files and other workspaces do not stay in memory.
    this.cache = cache;
    this.facts = facts;
    this.graph = graph;
    return {
      analyzedFiles: sourceFiles.length - skipped.size,
      skippedFiles: sourceFiles.flatMap((file) => {
        const reason = skipped.get(file);
        return reason === undefined ? [] : [{ file, reason }];
      }),
      usages: addUses(usages, passedOn),
      changes,
      links: graph.describe(),
    };
  }

  public async analyzeText(file: string, text: string): Promise<FileAnalysis | undefined> {
    const isRelevant = this.isRelevant(text) || this.graph?.usesPassedOn(file, readSpecifiers(text)) === true;
    const result = isRelevant ? this.transform(file, text, hashText(text), this.graph) : NO_USE;
    return "skipped" in result ? undefined : { usages: result.usages, changes: result.changes };
  }

  private async readFacts(
    files: WorkspaceFiles,
    sourceFiles: readonly string[],
    skipped: Map<string, string>,
    signal: AbortSignal | undefined,
  ): Promise<Map<string, FileFacts>> {
    const facts = new Map<string, FileFacts>();
    await inBatches(sourceFiles, signal, async (file) => ({ file, source: await readSource(files, file) }), async ({ file, source }) => {
      if ("skipped" in source) {
        skipped.set(file, source.skipped);
        return;
      }
      const { text } = source;
      const hash = hashText(text);
      const known = this.facts.get(file);
      if (known?.hash === hash) {
        facts.set(file, known);
        return;
      }
      const exports = this.mayPassOn(text) ? await this.readExports(file, text) : undefined;
      facts.set(file, {
        hash,
        specifiers: readSpecifiers(text),
        isRelevant: this.isRelevant(text),
        canExport: /\bexports?\b/.test(text),
        ...(exports ? { exports } : {}),
      });
    });
    return facts;
  }

  /** A file can also pass on what it got from a file that passes something on. */
  private async connect(files: WorkspaceFiles, facts: Map<string, FileFacts>, signal: AbortSignal | undefined): Promise<ModuleGraph> {
    const graph = new ModuleGraph(facts, this.modules);
    const checked = new Set<string>();
    const waiting = [...facts].flatMap(([file, { exports }]) => (exports ? [file] : []));
    for (let file = waiting.pop(); file !== undefined; file = waiting.pop()) {
      for (const importer of graph.importersOf(file)) {
        const item = facts.get(importer);
        if (!item?.canExport || item.exports || checked.has(importer)) {
          continue;
        }
        checked.add(importer);
        signal?.throwIfAborted();
        const source = await readSource(files, importer);
        const exports = "text" in source ? await this.readExports(importer, source.text) : undefined;
        if (exports) {
          facts.set(importer, { ...item, exports });
          waiting.push(importer);
        }
      }
    }
    return graph;
  }

  private async readExports(file: string, text: string): Promise<FileLinks["exports"]> {
    await new Promise((resolve) => setImmediate(resolve));
    try {
      const parsed = parseSource(file, text);
      const exports = parsed.syntaxError ? undefined : readExports(parsed);
      const references = exports ? [...exports.names.values(), exports.whole ?? null, ...exports.stars] : [];
      return references.some((item) => item && (isRelative(item.module) || this.modules.has(item.module))) ? exports : undefined;
    } catch {
      // The file itself is reported if a rule could match in it.
      return undefined;
    }
  }

  private transform(file: string, text: string, hash: string, graph: ModuleGraph | undefined): FileResult {
    try {
      const parsed = parseSource(file, text);
      return parsed.syntaxError
        ? { skipped: `Line ${parsed.syntaxError.line} has syntax that could not be parsed.` }
        : transformSource({ file, text, hash }, parsed, this.index, graph && projectContext(file, graph));
    } catch (error) {
      // One unusual file must not end the analysis. The session logs and reports every skipped file.
      // The message stays out, because it could quote source code.
      return { skipped: `The analyzer failed on this file (${error instanceof Error ? error.name : "unknown error"}).` };
    }
  }
}

function projectContext(file: string, graph: ModuleGraph): ProjectContext {
  return { follow: (reference) => graph.follow(file, reference), hashOf: (other) => graph.hashOf(other) };
}

/** Says what the files pass on, so that results are made again when that changes. */
function describeExports(facts: ReadonlyMap<string, FileFacts>): string {
  const relevant = [...facts].flatMap(([file, { exports, hash }]) => (exports ? [[file, hash]] : []));
  return relevant.length === 0 ? "" : hashText(JSON.stringify(relevant));
}

/** Connects the place that exports an API with the places in other files that use it. */
function addUses(usages: readonly SourceUsage[], passedOn: readonly PassedOnUse[]): SourceUsage[] {
  const places = new Map<string, Set<string>>();
  for (const { sourceRuleId, namedIn, place } of passedOn) {
    const key = JSON.stringify([sourceRuleId, namedIn]);
    places.set(key, (places.get(key) ?? new Set()).add(place));
  }
  return usages.map((usage) => {
    const usedIn = places.get(JSON.stringify([usage.sourceRuleId, usage.file]));
    return usedIn ? { ...usage, usedIn: [...usedIn] } : usage;
  });
}

/** Reads a few items at the same time, and handles them one after the other. */
async function inBatches<T, R>(
  items: readonly T[],
  signal: AbortSignal | undefined,
  read: (item: T) => Promise<R>,
  handle: (result: R) => Promise<void>,
): Promise<void> {
  for (let start = 0; start < items.length; start += CONCURRENT_READS) {
    signal?.throwIfAborted();
    for (const result of await Promise.all(items.slice(start, start + CONCURRENT_READS).map(read))) {
      await handle(result);
    }
  }
}

async function readSource(
  files: WorkspaceFiles,
  file: string,
): Promise<{ readonly text: string } | { readonly skipped: string }> {
  try {
    return { text: await files.readText(file) };
  } catch (error) {
    if (!(error instanceof WorkspaceAccessError)) {
      throw error;
    }
    return { skipped: error.message };
  }
}
