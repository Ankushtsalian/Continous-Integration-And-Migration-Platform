import semver from "semver";
import type { DependencyAssessment, DependencyFinding, DependencyStatus } from "../../models/migrationPlan";
import type { DependencyInventory } from "../../models/projectMetadata";
import { byText, unique } from "../../utils/guards";

/**
 * Compares each package's `engines` range with the target. A range that allows
 * the target is the author's statement and is never reported as verified.
 */
export function assessDependencies(
  inventory: DependencyInventory,
  sourceRelease: string,
  targetRelease: string,
): DependencyAssessment {
  const counts: Record<DependencyStatus, number> = { excluded: 0, allowed: 0, unknown: 0 };
  const excluded = new Map<string, DependencyFinding>();
  const unknownDirect: string[] = [];

  for (const item of inventory.packages) {
    const range = item.engines === undefined ? null : semver.validRange(item.engines);
    const status: DependencyStatus =
      range === null ? "unknown" : semver.satisfies(targetRelease, range) ? "allowed" : "excluded";
    counts[status] += 1;
    if (status === "excluded" && range !== null) {
      const key = `${item.name}@${item.version}`;
      excluded.set(key, {
        name: item.name,
        version: item.version,
        direct: item.direct || (excluded.get(key)?.direct ?? false),
        engines: item.engines ?? "",
        alreadyExcluded: !semver.satisfies(sourceRelease, range),
      });
    } else if (status === "unknown" && item.direct) {
      unknownDirect.push(`${item.name} ${item.version}`);
    }
  }

  return {
    evidenceSource:
      inventory.source === "none"
        ? "no dependency metadata"
        : inventory.files.join(", ") || "packages installed in node_modules",
    complete: inventory.complete,
    counts,
    excluded: [...excluded.values()].sort(
      (left, right) =>
        Number(left.alreadyExcluded) - Number(right.alreadyExcluded) ||
        Number(right.direct) - Number(left.direct) ||
        byText(left.name, right.name),
    ),
    unknownDirect: unique(unknownDirect).sort(byText),
  };
}
