import type { ValidationProblem, ValidationReport, ValidationResult } from "../../models/execution";

/** Tools that name this many problems may have more. */
export const PROBLEM_LIMIT = 100;

/** Only what ran can be compared later. */
export function toBaseline(report: ValidationReport, target: string): ValidationReport {
  return { ...report, target, results: report.results.filter(hasRun) };
}

/** Separates what the migration broke from what was already broken. */
export function compareWithBaseline(report: ValidationReport, baseline: ValidationReport | undefined): ValidationReport {
  if (!baseline || baseline.target !== report.target) {
    return report;
  }
  const before = new Map(baseline.results.map((result) => [result.id, result]));
  return {
    ...report,
    comparedWith: baseline.finishedAt,
    results: report.results.map((result) => {
      const earlier = before.get(result.id);
      return earlier && hasRun(result) ? compare(result, earlier) : result;
    }),
  };
}

function hasRun({ command, status }: ValidationResult): boolean {
  return command !== undefined && (status === "passed" || status === "failed" || status === "warning");
}

function compare(result: ValidationResult, before: ValidationResult): ValidationResult {
  const say = (comparison: NonNullable<ValidationResult["comparison"]>, text: string): ValidationResult => ({
    ...result,
    comparison,
    detail: `${result.detail} ${text}`,
  });
  if (result.status !== "failed") {
    return before.status === "failed" ? say("fixed", "It failed before the migration.") : result;
  }
  const { problems = [] } = result;
  const { problems: known = [] } = before;
  if (before.status !== "failed") {
    return say("new-failure", "It did not fail before the migration.");
  }
  const isComplete = problems.length > 0 && known.length > 0 && known.length < PROBLEM_LIMIT;
  if (!isComplete) {
    return say("failed-before", "It also failed before the migration. CIMP cannot tell whether the reasons are the same.");
  }
  const counts = countProblems(known);
  const now = countProblems(problems);
  const isNew = (problem: ValidationProblem): boolean => (now.get(keyOf(problem)) ?? 0) > (counts.get(keyOf(problem)) ?? 0);
  const added = [...now].reduce((sum, [key, count]) => sum + Math.max(0, count - (counts.get(key) ?? 0)), 0);
  return added === 0
    ? say("failed-before", "It failed before the migration with the same problems.")
    : {
        ...say("new-failure", `It also failed before the migration, but ${added === 1 ? "1 problem is" : `${added} problems are`} new.`),
        problems: problems.map((problem) => (isNew(problem) ? { ...problem, isNew: true as const } : problem)),
      };
}

/** Without the line, because edits move code. */
function keyOf({ code, file = "" }: ValidationProblem): string {
  return JSON.stringify([code, file]);
}

function countProblems(problems: readonly ValidationProblem[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const problem of problems) {
    counts.set(keyOf(problem), (counts.get(keyOf(problem)) ?? 0) + 1);
  }
  return counts;
}
