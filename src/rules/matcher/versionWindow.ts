import semver from "semver";
import type { MigrationRule } from "../../models/migrationRule";

type Window = Pick<MigrationRule, "effectiveIn" | "until">;

/** The release line as a comparable pair: Node.js 0.x used the minor version for lines. */
function compareLines(left: semver.SemVer, right: semver.SemVer): number {
  return left.major - right.major || (left.major === 0 ? left.minor - right.minor : 0);
}

/**
 * Whether a release contains a change that first shipped in `firstReleases`.
 * Within a listed line the exact release decides. Other lines contain the change
 * only when they are newer than every listed line: a change in 24.0.0 that was
 * backported to 22.14.0 is in 24 and 25, but not in 23.
 */
export function hasReached(version: string, firstReleases: readonly string[]): boolean {
  const release = new semver.SemVer(version);
  const firsts = firstReleases.map((first) => new semver.SemVer(first));
  const sameLine = firsts.filter((first) => compareLines(first, release) === 0);
  return sameLine.length > 0
    ? sameLine.some((first) => semver.gte(release, first))
    : firsts.every((first) => compareLines(release, first) > 0);
}

export function isInEffect(rule: Window, version: string): boolean {
  return hasReached(version, rule.effectiveIn) && !(rule.until && hasReached(version, rule.until));
}

/** A migration meets a change when the target has it and the source does not. */
export function appliesBetween(rule: Window, source: string, target: string): boolean {
  return isInEffect(rule, target) && !isInEffect(rule, source);
}
