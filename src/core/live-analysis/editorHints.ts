import type { MigrationPlan } from "../../models/migrationPlan";
import type { MigrationRule, RuleSeverity } from "../../models/migrationRule";
import type { CodeChange, SourceUsage } from "../../models/sourceAnalysis";
import type { SourceRule } from "../../models/sourceRule";
import { hasReached } from "../../rules/matcher/versionWindow";
import type { FileAnalysis } from "../contracts";

/** One place in an open file that the migration is about. */
export interface EditorHint {
  readonly usage: SourceUsage;
  readonly severity: RuleSeverity;
  readonly message: string;
  readonly ruleId: string;
  /** Absent when a person has to make the change. */
  readonly change?: CodeChange;
}

const SEVERITIES: readonly RuleSeverity[] = ["breaking", "warning", "info"];

/**
 * Keeps the uses that matter for the plan, one for each place. Later stages count too, but
 * a change is offered only if its result works on the version of the current stage.
 */
export function createHints(
  { usages, changes }: FileAnalysis,
  plan: MigrationPlan,
  sourceRulesFor: (ruleId: string) => readonly SourceRule[],
): EditorHint[] {
  const [current] = plan.stages;
  if (!current) {
    return [];
  }
  const rank = ({ severity }: { readonly severity: RuleSeverity }): number => SEVERITIES.indexOf(severity);
  const rules = new Map<string, { readonly rule: MigrationRule; readonly version: string }>();
  for (const stage of plan.stages) {
    for (const { rule } of stage.findings) {
      for (const { id } of sourceRulesFor(rule.id)) {
        const known = rules.get(id);
        if (!known || rank(rule) < rank(known.rule)) {
          rules.set(id, { rule, version: stage.to.text });
        }
      }
    }
  }
  const usable = new Map(
    changes.filter((change) => hasReached(current.comparedTo, change.availableSince)).map((change) => [change.id, change]),
  );
  const hints = new Map<string, EditorHint>();
  for (const usage of usages) {
    const match = rules.get(usage.sourceRuleId);
    if (!match) {
      continue;
    }
    const { rule, version } = match;
    const change = usage.changeId === undefined ? undefined : usable.get(usage.changeId);
    const advice = change
      ? `Quick Fix: ${change.title}.${change.note === undefined ? "" : ` ${change.note}`}`
      : (usage.manualReason ?? rule.transformation.guidance);
    const hint: EditorHint = {
      usage,
      severity: rule.severity,
      message: `Node.js ${version}: ${rule.title.replaceAll("`", "")}. ${advice}`,
      ruleId: rule.id,
      ...(change ? { change } : {}),
    };
    const place = `${usage.line}:${usage.column}`;
    const other = hints.get(place);
    if (!other || Number(hint.change !== undefined) - Number(other.change !== undefined) > 0 || rank(hint) < rank(other)) {
      hints.set(place, other?.change && !change ? { ...hint, change: other.change, message: other.message } : hint);
    }
  }
  return [...hints.values()];
}
