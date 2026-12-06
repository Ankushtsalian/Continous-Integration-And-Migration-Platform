import type { FileAnalysis } from "../core/contracts";
import type { RuleExample, SourceRule } from "../models/sourceRule";
import { applyChanges } from "./generator/textEdits";
import { SourceCodeAnalyzer } from "./SourceCodeAnalyzer";

/** The analysis of the first file type that can parse the text: JavaScript, then TypeScript. */
export async function analyzeSample(
  rule: SourceRule,
  text: string,
  file?: string,
): Promise<{ readonly file: string; readonly analysis: FileAnalysis } | undefined> {
  const analyzer = new SourceCodeAnalyzer([rule]);
  for (const name of file ? [file] : ["example.js", "example.ts"]) {
    const analysis = await analyzer.analyzeText(name, text);
    if (analysis) {
      return { file: name, analysis };
    }
  }
  return undefined;
}

/** Runs a rule on its own example. Returns what is wrong, or undefined if the rule does what it promises. */
export async function testExample(rule: SourceRule, { before, after }: RuleExample, file?: string): Promise<string | undefined> {
  const old = await analyzeSample(rule, before, file);
  const updated = old && (await analyzeSample(rule, after, old.file));
  if (!old || !updated) {
    return '"before" or "after" is not valid code.';
  }
  if (old.analysis.usages.length === 0) {
    return 'The match finds nothing in "before".';
  }
  if (!rule.patterns.some(({ fix }) => fix)) {
    return updated.analysis.usages.length > 0 ? 'The match also finds "after".' : undefined;
  }
  if (updated.analysis.changes.length > 0) {
    return 'The fix also changes "after", so it would never end.';
  }
  const { changes, usages } = old.analysis;
  const manual = usages.find(({ changeId }) => changeId === undefined);
  if (changes.length === 0) {
    return `The fix cannot change "before". ${manual?.manualReason ?? ""}`.trim();
  }
  const result = applyChanges(before, changes);
  // An "after" that keeps the import that is no longer used says the same. Fixes from before 0.17.6 do.
  const keeping = applyChanges(before, changes.map((change) => ({ ...change, removals: change.removals.filter(({ onlyWhole }) => !onlyWhole) })));
  if ([result, keeping].some((text) => text.trim() === after.trim())) {
    return undefined;
  }
  return manual
    ? `The fix cannot change "before". ${manual.manualReason ?? ""}`.trim()
    : `The fix gives this instead of "after": ${result.trim()}`;
}
