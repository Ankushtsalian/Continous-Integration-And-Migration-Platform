import semver from "semver";
import type { ConfigurationChange } from "../models/migrationPlan";
import type { NodeVersion } from "../models/nodeVersion";
import type { VersionEvidence } from "../models/versionEvidence";

/** Lists every declaration that would contradict the target. Proposes values; edits nothing. */
export function planConfigurationChanges(
  evidence: readonly VersionEvidence[],
  target: NodeVersion,
  targetRelease: string,
): ConfigurationChange[] {
  return evidence.flatMap((item): ConfigurationChange[] => {
    if (!item.inScope || item.file === undefined) {
      return [];
    }
    const { spec } = item;
    const base = {
      file: item.file,
      location: item.location,
      ...(item.line === undefined ? {} : { line: item.line }),
      current: spec.text || "(not set)",
    };
    if (spec.kind === "floating" || spec.kind === "unresolved") {
      return item.role === "hint" ? [] : [{ ...base, guidance: `Check that this selects ${target.text}. ${spec.reason}` }];
    }
    if (item.source === "types-node") {
      return semver.intersects(spec.range, `${target.major}.x`)
        ? []
        : [{ ...base, proposed: `^${target.major}.0.0`, guidance: "Use type definitions for the target version." }];
    }
    if (semver.satisfies(targetRelease, spec.range)) {
      return [];
    }
    if (spec.kind === "range") {
      return [
        {
          ...base,
          guidance:
            item.source === "ci"
              ? `Add ${target.text} to the tested versions, and remove the ones you stop supporting.`
              : `Change the range so that it allows ${target.text}. Decide whether older versions stay supported.`,
        },
      ];
    }
    return [{ ...base, proposed: matchPrecision(spec, target), guidance: "Replace only the version number." }];
  });
}

/** Keeps the project's style: a file that names only a major version keeps doing so. */
function matchPrecision(current: NodeVersion, target: NodeVersion): string {
  if (current.precision === "major" && target.major > 0) {
    return String(target.major);
  }
  return current.precision === "minor" && target.minor !== undefined
    ? `${target.major}.${target.minor}`
    : target.text;
}
