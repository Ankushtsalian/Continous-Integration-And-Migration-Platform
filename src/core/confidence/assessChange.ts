import type { MigrationRun, ValidationReport } from "../../models/execution";
import type { ProjectMetadata } from "../../models/projectMetadata";
import type { CodeChange, ProjectLinks, SourceUsage } from "../../models/sourceAnalysis";
import { unique } from "../../utils/guards";
import { owningPackage } from "../project-discovery/packageOwnership";

/** A learned fix counts as proven after it passed the tests of this many migrations. */
export const PROVEN = 3;
/** Rule ids of fixes that an assistant wrote down. They are high risk until they are proven. */
const LEARNED = "learned/";
/** A new lint message says nothing about whether a fix works. */
const PROOF = /^(?:types|build|test|integration)(?:@|$)/;

/** In how many migrations a fix passed or failed the tests of a project. */
export interface TrackRecord {
  readonly verified: number;
  readonly failed: number;
}
export type Experience = ReadonlyMap<string, TrackRecord>;

export interface Assessment {
  readonly change: CodeChange;
  readonly reasons: readonly string[];
}

export function readExperience(runs: readonly MigrationRun[]): Experience {
  const experience = new Map<string, TrackRecord>();
  for (const run of runs) {
    const kept = new Set(run.files.filter((file) => !file.restored).map((file) => file.path));
    for (const key of unique(run.changes.flatMap(({ fixKey }) => fixKey ?? []))) {
      const own = run.changes.filter(({ fixKey }) => fixKey === key);
      const failed = own.some(({ outcome }) => outcome === "failed");
      // Tests can miss the reason for which someone took a change back.
      const verified = !failed && own.some(({ outcome, file }) => outcome === "verified" && kept.has(file));
      const known = experience.get(key) ?? { verified: 0, failed: 0 };
      experience.set(key, { verified: known.verified + Number(verified), failed: known.failed + Number(failed) });
    }
  }
  return experience;
}

/**
 * Decides how far a change can be trusted in this project, from how it was matched, whether
 * tests would notice a mistake, and how the same fix did before. The risk decides which
 * changes need a confirmation of their own, so this is also what confidence changes.
 */
export function assessChange(
  change: CodeChange,
  usages: readonly SourceUsage[],
  links: ProjectLinks | undefined,
  experience: Experience,
): Assessment {
  // Version files have no rule with a fix, and tests do not load them.
  if (change.fixKey === undefined) {
    return { change, reasons: [] };
  }
  const { verified, failed } = experience.get(change.fixKey) ?? { verified: 0, failed: 0 };
  const isPossible = usages.some(({ certainty }) => certainty === "possible");
  const isTested = links?.tested.has(change.file) === true;
  const isProven = verified >= PROVEN && failed === 0;
  const isSuspect = failed > verified;
  const times = (count: number): string => (count === 1 ? "1 migration" : `${count} migrations`);
  const reasons = [
    isPossible ? "Only the name matches, so this can be something else" : "The code certainly uses this API",
    isTested
      ? "A test file loads this file, directly or through others"
      : links?.hasTests === true
        ? "No test file loads this file"
        : "The project has no test files that CIMP can see",
    ...(verified > 0 ? [`This fix passed the tests in ${times(verified)}`] : []),
    ...(failed > 0 ? [`Something failed after this fix in ${times(failed)}`] : []),
  ];
  const confidence =
    isPossible || isSuspect ? "low" : isProven ? "high" : change.confidence === "high" && !isTested ? "medium" : change.confidence;
  const risk = isSuspect
    ? "high"
    : // Only for learned fixes, which are high risk by default. Others are because a person said so.
      isProven && isTested && !isPossible && change.risk === "high" && change.fixKey.startsWith(LEARNED)
      ? "medium"
      : change.risk;
  return { change: { ...change, confidence, risk }, reasons };
}

/**
 * The run with what a validation shows about its changes. `unchanged` has the files with
 * exactly the content that the run wrote. Others prove nothing.
 */
export function recordOutcomes(
  run: MigrationRun,
  report: ValidationReport,
  unchanged: ReadonlySet<string>,
  tested: ReadonlySet<string>,
  { packageDirectories }: Pick<ProjectMetadata, "packageDirectories">,
): MigrationRun {
  if (run.target !== report.target || report.runtime === undefined) {
    return run;
  }
  const isBroken = report.results.some(({ id, comparison }) => comparison === "new-failure" && PROOF.test(id));
  const passed = new Set(report.results.filter(({ status }) => status === "passed").map(({ id }) => id));
  const changes = run.changes.map((change) => {
    if (!unchanged.has(change.file)) {
      return change;
    }
    if (isBroken) {
      return change.outcome === "verified" ? change : { ...change, outcome: "failed" as const };
    }
    const testsPassed = passed.has("test") || passed.has(`test@${owningPackage(change.file, packageDirectories)}`);
    return testsPassed && tested.has(change.file) ? { ...change, outcome: "verified" as const } : change;
  });
  return { ...run, changes };
}
