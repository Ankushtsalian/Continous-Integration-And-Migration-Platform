import semver from "semver";
import type { ConfigurationChange } from "../models/migrationPlan";
import type { RuleLevel } from "../models/migrationRule";
import type { NodeVersion } from "../models/nodeVersion";
import type { CodeChange } from "../models/sourceAnalysis";
import type { EvidenceSource, VersionEvidence } from "../models/versionEvidence";

/** What a change reaches beyond this machine decides its risk. */
const IMPACT: Readonly<Partial<Record<EvidenceSource, { readonly risk: RuleLevel; readonly note: string }>>> = {
  dockerfile: { risk: "medium", note: "Check that this image tag exists. Not every variant is published for every version." },
  "docker-compose": { risk: "medium", note: "Check that this image tag exists. Not every variant is published for every version." },
  ci: { risk: "medium", note: "Takes effect the next time the pipeline runs." },
  deployment: {
    risk: "high",
    note: "Changes the runtime of your deployed application the next time you deploy. Check that your provider supports it.",
  },
};

/** Lists every declaration that would contradict the target. Edits nothing. */
export function planConfigurationChanges(
  evidence: readonly VersionEvidence[],
  target: NodeVersion,
  targetRelease: string,
): ConfigurationChange[] {
  const proposals = evidence.flatMap((item): { item: VersionEvidence; proposal: ConfigurationChange }[] => {
    const proposal = propose(item, target, targetRelease);
    return proposal ? [{ item, proposal }] : [];
  });
  const proposed = new Map(proposals.map(({ item, proposal }) => [item.id, proposal.proposed]));
  return proposals.map(({ item, proposal }) => {
    const change = createChange(item, proposal.proposed, proposed);
    return change ? { ...proposal, change } : proposal;
  });
}

function propose(item: VersionEvidence, target: NodeVersion, targetRelease: string): ConfigurationChange | undefined {
  if (!item.inScope || item.file === undefined) {
    return undefined;
  }
  const { spec } = item;
  const line = item.line ?? item.position?.line;
  const base = {
    file: item.file,
    location: item.location,
    ...(line === undefined ? {} : { line }),
    current: spec.text || "(not set)",
  };
  if (spec.kind === "floating" || spec.kind === "unresolved") {
    return item.role === "hint" ? undefined : { ...base, guidance: `Check that this selects ${target.text}. ${spec.reason}` };
  }
  if (item.source === "types-node") {
    return semver.intersects(spec.range, `${target.major}.x`)
      ? undefined
      : {
          ...base,
          proposed: `^${target.major}.0.0`,
          guidance: "Update it with your package manager, so that the lockfile changes too.",
        };
  }
  if (semver.satisfies(targetRelease, spec.range)) {
    return undefined;
  }
  if (spec.kind === "range") {
    const [operator] = /^[~^](?=\d+(?:\.\d+){0,2}$)/.exec(spec.text) ?? [];
    if (operator !== undefined) {
      return {
        ...base,
        proposed: `${operator}${target.text}`,
        guidance: "Replace the version. The old range allowed one release line, and so does the new one.",
      };
    }
    return {
      ...base,
      guidance:
        item.source === "ci"
          ? `Add ${target.text} to the tested versions, and remove the ones you stop supporting.`
          : `Change the range so that it allows ${target.text}. Decide whether older versions stay supported.`,
    };
  }
  return {
    ...base,
    // Volta accepts only exact versions.
    proposed: item.source === "volta" ? targetRelease : matchPrecision(spec, target),
    guidance: "Replace only the version number.",
  };
}

/** An edit that can be previewed and applied. Undefined if a person has to make the change. */
function createChange(
  item: VersionEvidence,
  proposed: string | undefined,
  allProposed: ReadonlyMap<string, string | undefined>,
): CodeChange | undefined {
  const { file, position, fileHash, source } = item;
  if (!position || proposed === undefined || file === undefined || fileHash === undefined || source === "types-node") {
    return undefined;
  }
  // One place can decide several declarations, such as an ARG that two images use.
  const agrees = position.declarations.every((index) => allProposed.get(`${file}#${index}`) === proposed);
  if (!agrees || (position.plainNumber && /\.ya?ml$/i.test(file) && /^\d+\.\d*0$/.test(proposed))) {
    return undefined;
  }
  const impact = IMPACT[source];
  return {
    id: `configuration:${file}:${position.start}:${proposed}:${fileHash}`,
    sourceRuleId: "configuration",
    file,
    fileHash,
    line: position.line,
    title: `Change Node.js ${item.spec.text} to ${proposed}`,
    edits: [{ start: position.start, end: position.end, text: proposed }],
    removals: [],
    risk: impact?.risk ?? "low",
    confidence: "high",
    availableSince: [],
    ...(impact ? { note: impact.note } : {}),
  };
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
