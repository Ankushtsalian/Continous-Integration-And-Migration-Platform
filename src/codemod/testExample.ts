import type { RuleExample } from "../core/contracts";
import type { SourceRule } from "../models/sourceRule";
import { applyChanges } from "./generator/textEdits";
import { SourceCodeAnalyzer } from "./SourceCodeAnalyzer";

/** Runs a rule on its own example. Returns what is wrong, or undefined if the rule does what it promises. */
export async function testExample(rule: SourceRule, { before, after }: RuleExample): Promise<string | undefined> {
  const analyzer = new SourceCodeAnalyzer([rule]);
  // JavaScript first. TypeScript is tried for examples that only it can parse.
  for (const file of ["example.js", "example.ts"]) {
    const [old, updated] = [await analyzer.analyzeText(file, before), await analyzer.analyzeText(file, after)];
    if (!old || !updated) {
      continue;
    }
    if (old.usages.length === 0) {
      return 'The match finds nothing in "before".';
    }
    if (updated.usages.length > 0) {
      return 'The match also finds "after", so the fix would never end.';
    }
    if (!rule.patterns.some(({ fix }) => fix)) {
      return undefined;
    }
    const manual = old.usages.find(({ changeId }) => changeId === undefined);
    if (manual) {
      return `The fix cannot change "before". ${manual.manualReason ?? ""}`.trim();
    }
    const result = applyChanges(before, old.changes);
    // An "after" that keeps the import that is no longer used says the same. Fixes from before 0.17.6 do.
    const keeping = applyChanges(before, old.changes.map((change) => ({ ...change, removals: change.removals.filter(({ onlyWhole }) => !onlyWhole) })));
    return [result, keeping].some((text) => text.trim() === after.trim()) ? undefined : `The fix gives this instead of "after": ${result.trim()}`;
  }
  return '"before" or "after" is not valid code.';
}
