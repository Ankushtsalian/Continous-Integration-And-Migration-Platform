import type { SourceAnalyzer, WorkspaceFiles } from "../core/contracts";
import { WorkspaceAccessError } from "../core/workspace/WorkspaceReader";
import type { CodeChange, SourceAnalysis, SourceUsage } from "../models/sourceAnalysis";
import type { SourceRule } from "../models/sourceRule";
import { hashText } from "../utils/hash";
import { parseSource } from "./parser/sourceParser";
import { parseTemplate } from "./transformer/expressionTemplate";
import { transformSource, type SourceResult } from "./transformer/transformSource";

/** Analyzes source files one at a time and yields in between, so the host stays responsive. */
export class SourceCodeAnalyzer implements SourceAnalyzer {
  private readonly relevant: RegExp;

  public constructor(private readonly rules: readonly SourceRule[]) {
    for (const rule of rules) {
      for (const { fix } of rule.patterns) {
        if (fix?.action.kind === "expression" && !parseTemplate(fix.action.template)) {
          throw new Error(`Source rule ${rule.id} has an unsupported template.`);
        }
      }
    }
    this.relevant = createFilter(rules);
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

    for (const file of sourceFiles) {
      signal?.throwIfAborted();
      let text: string;
      try {
        text = await files.readText(file);
      } catch (error) {
        if (!(error instanceof WorkspaceAccessError)) {
          throw error;
        }
        skippedFiles.push({ file, reason: error.message });
        continue;
      }
      if (this.relevant.test(text)) {
        await new Promise((resolve) => setImmediate(resolve));
        const result = this.analyzeText(file, text);
        if ("skipped" in result) {
          skippedFiles.push({ file, reason: result.skipped });
          continue;
        }
        usages.push(...result.usages);
        changes.push(...result.changes);
      }
      analyzedFiles += 1;
    }
    return { analyzedFiles, skippedFiles, usages, changes };
  }

  private analyzeText(file: string, text: string): SourceResult | { readonly skipped: string } {
    try {
      const parsed = parseSource(file, text);
      return parsed.syntaxError
        ? { skipped: `Line ${parsed.syntaxError.line} has syntax that could not be parsed.` }
        : transformSource({ file, text, hash: hashText(text) }, parsed, this.rules);
    } catch (error) {
      // One unusual file must not end the analysis. The session logs and reports every skipped file.
      // The message stays out, because it could quote source code.
      return { skipped: `The analyzer failed on this file (${error instanceof Error ? error.name : "unknown error"}).` };
    }
  }
}

/** A file without any of these words cannot match a rule, so it need not be parsed. */
function createFilter(rules: readonly SourceRule[]): RegExp {
  const words = new Set(
    rules.flatMap((rule) =>
      rule.patterns.flatMap(({ match }) => {
        switch (match.kind) {
          case "member":
            return match.names.map((name) => name.slice(name.lastIndexOf(".") + 1));
          case "module":
          case "property":
            return match.names;
          case "string":
            return match.values;
          case "import-assertion":
            return ["assert"];
        }
      }),
    ),
  );
  const escaped = [...words].map((word) => word.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&"));
  return escaped.length > 0 ? new RegExp(escaped.join("|")) : /(?!)/;
}
