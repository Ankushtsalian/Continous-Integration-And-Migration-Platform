import type { Finding, FindingStatus, MigrationPlan } from "../../models/migrationPlan";
import type { RuleSeverity } from "../../models/migrationRule";
import { parseNodeVersion, releaseLineId } from "../version-management/nodeVersionParser";

export interface ReleaseImpact {
  readonly line: string;
  readonly counts: Readonly<Record<FindingStatus, number>>;
  readonly total: number;
}

/** Findings of a plan, each rule once. A sequential plan can meet a rule at several stops. */
export function uniqueFindings(plan: MigrationPlan): readonly Finding[] {
  return [
    ...new Map(plan.stages.flatMap((stage) => stage.findings).map((finding) => [finding.rule.id, finding])).values(),
  ];
}

/** How many changes each release line on the path brings, by what CIMP found out about them. */
export function releaseImpact(plan: MigrationPlan, severities: readonly RuleSeverity[]): readonly ReleaseImpact[] {
  const lines = [...new Set(plan.stages.flatMap((stage) => stage.releaseLines))];
  const counts = new Map(
    lines.map((line) => [line, { affected: 0, review: 0, "not-checked": 0, "not-found": 0 } as Record<FindingStatus, number>]),
  );
  for (const { rule, status } of uniqueFindings(plan)) {
    const entry = counts.get(lineOfRule(rule.effectiveIn, lines) ?? "");
    if (entry && severities.includes(rule.severity)) {
      entry[status] += 1;
    }
  }
  return lines.map((line) => {
    const entry = counts.get(line) ?? { affected: 0, review: 0, "not-checked": 0, "not-found": 0 };
    return { line, counts: entry, total: Object.values(entry).reduce((sum, count) => sum + count, 0) };
  });
}

/** The first line on the path that has the change. A backport to an older line does not count. */
function lineOfRule(effectiveIn: readonly string[], lines: readonly string[]): string | undefined {
  const own = new Set(
    effectiveIn.flatMap((release) => {
      const version = parseNodeVersion(release);
      return (version && releaseLineId(version)) ?? [];
    }),
  );
  return lines.find((line) => own.has(line)) ?? lines[0];
}
