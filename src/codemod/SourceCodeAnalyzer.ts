import type { FileAnalysis, SourceAnalyzer, WorkspaceFiles } from "../core/contracts";
import { WorkspaceAccessError } from "../core/workspace/WorkspaceReader";
import type { CodeChange, SourceAnalysis, SourceUsage } from "../models/sourceAnalysis";
import type { SourceRule } from "../models/sourceRule";
import { RulePackError } from "../rules/loader/fields";
import { hashText } from "../utils/hash";
import { createSourceFilter } from "./sourceFilter";
import { parseSource } from "./parser/sourceParser";
import { parseHelper } from "./transformer/helperFix";
import { parseTemplate } from "./transformer/expressionTemplate";
import { RuleIndex } from "./transformer/ruleIndex";
import { transformSource, type SourceResult } from "./transformer/transformSource";

/** Reading waits mostly for the disk, so a few files are read at the same time. */
const CONCURRENT_READS = 16;

type FileResult = SourceResult | { readonly skipped: string };

interface CachedResult {
  readonly hash: string;
  readonly result: FileResult;
}

const NO_USE: SourceResult = { usages: [], changes: [] };

/**
 * Parses source files one at a time and yields in between, so the host stays responsive.
 * Results are kept in memory for files whose content does not change.
 */
export class SourceCodeAnalyzer implements SourceAnalyzer {
  private readonly isRelevant: (text: string) => boolean;
  private readonly index: RuleIndex;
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
  }

  public async analyze(
    files: WorkspaceFiles,
    sourceFiles: readonly string[],
    signal?: AbortSignal,
  ): Promise<SourceAnalysis> {
    const usages: SourceUsage[] = [];
    const changes: CodeChange[] = [];
    const skippedFiles: { file: string; reason: string }[] = [];
    let analyzedFiles = 0;
    const cache = new Map<string, CachedResult>();

    for (let start = 0; start < sourceFiles.length; start += CONCURRENT_READS) {
      signal?.throwIfAborted();
      const batch = await Promise.all(
        sourceFiles.slice(start, start + CONCURRENT_READS).map(async (file) => ({ file, ...(await readSource(files, file)) })),
      );
      for (const item of batch) {
        const { file } = item;
        if ("skipped" in item) {
          skippedFiles.push({ file, reason: item.skipped });
          continue;
        }
        const result = await this.analyzeFile(file, item.text, cache, signal);
        if ("skipped" in result) {
          skippedFiles.push({ file, reason: result.skipped });
          continue;
        }
        usages.push(...result.usages);
        changes.push(...result.changes);
        analyzedFiles += 1;
      }
    }
    // Replaced as a whole, so deleted files and other workspaces do not stay in memory.
    this.cache = cache;
    return { analyzedFiles, skippedFiles, usages, changes };
  }

  private async analyzeFile(
    file: string,
    text: string,
    cache: Map<string, CachedResult>,
    signal: AbortSignal | undefined,
  ): Promise<FileResult> {
    if (!this.isRelevant(text)) {
      return NO_USE;
    }
    const hash = hashText(text);
    const known = this.cache.get(file);
    if (known?.hash === hash) {
      cache.set(file, known);
      return known.result;
    }
    await new Promise((resolve) => setImmediate(resolve));
    signal?.throwIfAborted();
    const result = this.transform(file, text, hash);
    cache.set(file, { hash, result });
    return result;
  }

  public async analyzeText(file: string, text: string): Promise<FileAnalysis | undefined> {
    const result = this.isRelevant(text) ? this.transform(file, text, hashText(text)) : NO_USE;
    return "skipped" in result ? undefined : result;
  }

  private transform(file: string, text: string, hash: string): FileResult {
    try {
      const parsed = parseSource(file, text);
      return parsed.syntaxError
        ? { skipped: `Line ${parsed.syntaxError.line} has syntax that could not be parsed.` }
        : transformSource({ file, text, hash }, parsed, this.index);
    } catch (error) {
      // One unusual file must not end the analysis. The session logs and reports every skipped file.
      // The message stays out, because it could quote source code.
      return { skipped: `The analyzer failed on this file (${error instanceof Error ? error.name : "unknown error"}).` };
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
