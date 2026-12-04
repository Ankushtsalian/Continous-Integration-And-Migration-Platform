import semver from "semver";
import { ConfigParseError } from "../../configuration/parsedConfig";
import { parseRuntimeConfig } from "../../configuration/parseRuntimeConfig";
import { locateVersions } from "../../configuration/versionLocator";
import type { LocalRuntimeReport } from "../../models/localRuntime";
import type { NodeVersion, NodeVersionRange, NodeVersionSpec } from "../../models/nodeVersion";
import type { ProjectMetadata } from "../../models/projectMetadata";
import type {
  Confidence,
  SourceVersionDetection,
  VersionConflict,
  VersionDeclaration,
  VersionEvidence,
} from "../../models/versionEvidence";
import { hashText } from "../../utils/hash";
import type { ReleaseCatalog, SourceVersionDetector, WorkspaceFiles } from "../contracts";
import { isInScope } from "../project-discovery/packageOwnership";
import { WorkspaceAccessError } from "../workspace/WorkspaceReader";
import { combineAlternatives, parseNodeVersion, parseNodeVersionSpec } from "./nodeVersionParser";

const MAX_SUGGESTIONS = 8;
const PRECISION_RANK = { major: 0, minor: 1, patch: 2 } as const;

type Constrained<S extends NodeVersionSpec> = VersionEvidence & { readonly spec: S };

/** Collects version evidence from every configuration file and weighs it. */
export class EvidenceBasedVersionDetector implements SourceVersionDetector {
  public constructor(private readonly catalog: ReleaseCatalog) {}

  public async detect(
    files: WorkspaceFiles,
    metadata: ProjectMetadata,
    localRuntimes: LocalRuntimeReport,
    signal?: AbortSignal,
  ): Promise<SourceVersionDetection> {
    const evidence: VersionEvidence[] = [];
    const warnings: string[] = [];
    const deciding = metadata.analyzedPackages.length === 1 ? metadata.analyzedPackages : [""];

    for (const file of metadata.files.runtimeConfigFiles) {
      signal?.throwIfAborted();
      try {
        const text = await files.readText(file.path);
        const { declarations, notes } = parseRuntimeConfig(file.kind, text);
        const inScope = isInScope(file.path, deciding, metadata.packageDirectories);
        const items = declarations.map((declaration, index) =>
          this.toEvidence(declaration, `${file.path}#${index}`, file.path, inScope),
        );
        const positions = locateVersions(
          file.kind,
          text,
          declarations,
          items.map(({ spec }) => (spec.kind === "version" || spec.kind === "range" ? spec.text : undefined)),
        );
        const fileHash = hashText(text);
        evidence.push(
          ...items.map((item, index) => {
            const position = positions[index];
            return position ? { ...item, position, fileHash } : item;
          }),
        );
        warnings.push(...notes.map((note) => `${file.path}: ${note}.`));
      } catch (error) {
        if (!(error instanceof ConfigParseError || error instanceof WorkspaceAccessError)) {
          throw error;
        }
        warnings.push(`${file.path} was not used as version evidence: ${error.message.replace(/\.$/, "")}.`);
      }
    }

    const onPath = localRuntimes.runtimes.find((runtime) => runtime.origin === "PATH");
    if (onPath) {
      evidence.push({
        id: "local-runtime",
        source: "local-runtime",
        role: "hint",
        location: "Node.js on this machine's PATH",
        spec: onPath.version,
        inScope: true,
      });
    }
    const rootDecides = evidence.some((item) => item.inScope && item.role === "declaration");
    const weighed = rootDecides
      ? evidence
      : evidence.map((item) =>
          item.file !== undefined && isInScope(item.file, metadata.analyzedPackages, metadata.packageDirectories)
            ? { ...item, inScope: true }
            : item,
        );
    return { ...resolveEvidence(weighed, localRuntimes), evidence: weighed, warnings };
  }

  private toEvidence(
    declaration: VersionDeclaration,
    id: string,
    file: string,
    inScope: boolean,
  ): VersionEvidence {
    const { source, role, location, line, values, unresolvedReason } = declaration;
    return {
      id,
      source,
      role,
      file,
      location,
      ...(line === undefined ? {} : { line }),
      spec:
        unresolvedReason === undefined
          ? combineAlternatives(values.map((value) => parseNodeVersionSpec(value, this.catalog)))
          : { kind: "unresolved", text: values.join(", "), reason: unresolvedReason },
      inScope,
    };
  }
}

type Resolution = Omit<SourceVersionDetection, "evidence" | "warnings">;

/** Decides only when in-scope declarations are mutually compatible. */
export function resolveEvidence(
  evidence: readonly VersionEvidence[],
  localRuntimes: LocalRuntimeReport = { runtimes: [], warnings: [] },
): Resolution {
  const declarations = evidence.filter((item) => item.inScope && item.role === "declaration");
  const pins = declarations.filter(isPin);
  const ranges = declarations.filter(isRange);
  const openEnded = declarations.filter((item) => item.spec.kind === "floating" || item.spec.kind === "unresolved");
  const conflicts = findConflicts([...pins, ...ranges]);
  const suggestions = suggest(pins, ranges, evidence, localRuntimes);
  const base = { conflicts, suggestions };
  const caveat = openEnded.length > 0 ? ` ${count(openEnded.length, "declaration")} could not be tied to a fixed version.` : "";

  if (conflicts.length > 0) {
    return {
      ...base,
      status: "conflict",
      confidence: "none",
      explanation: `The project declares incompatible Node.js versions, so CIMP did not choose one.${caveat}`,
    };
  }
  // Compatible pins can differ only in precision, so the most precise one satisfies the rest.
  const [best] = [...pins].sort(
    (left, right) => PRECISION_RANK[right.spec.precision] - PRECISION_RANK[left.spec.precision],
  );
  if (best) {
    const pinFiles = new Set(pins.map((pin) => pin.file)).size;
    return {
      ...base,
      status: "detected",
      version: best.spec,
      confidence: rateConfidence(pins, pinFiles, openEnded.length),
      explanation: `${count(pinFiles, "file")} ${pinFiles === 1 ? "declares" : "agree on"} Node.js ${best.spec.text}.${caveat}`,
    };
  }
  if (ranges.length > 0) {
    return {
      ...base,
      status: "range-only",
      confidence: "low",
      explanation: `The project declares only a range of versions (${ranges.map((item) => item.spec.text).join("; ")}), so the version in use is not certain.${caveat}`,
    };
  }
  return {
    ...base,
    status: "undetermined",
    confidence: "none",
    explanation:
      openEnded.length > 0
        ? "The project mentions Node.js, but no declaration identifies a fixed version."
        : "No file in this project declares a Node.js version.",
  };
}

function rateConfidence(
  pins: readonly Constrained<NodeVersion>[],
  pinFiles: number,
  openEnded: number,
): Confidence {
  if (pinFiles > 1) {
    return openEnded > 0 ? "medium" : "high";
  }
  // CI alone shows what is tested, not necessarily what runs in production.
  return pins.every((pin) => pin.source === "ci") ? "low" : "medium";
}

/** Compares distinct constraints once, so ten identical CI jobs give one conflict. */
function findConflicts(items: readonly Constrained<NodeVersion | NodeVersionRange>[]): VersionConflict[] {
  const groups = new Map<string, Constrained<NodeVersion | NodeVersionRange>[]>();
  for (const item of items) {
    groups.set(item.spec.range, [...(groups.get(item.spec.range) ?? []), item]);
  }
  const distinct = [...groups.values()];
  return distinct.flatMap((left, index) =>
    distinct.slice(index + 1).flatMap((right): VersionConflict[] => {
      const [first] = left;
      const [second] = right;
      if (!first || !second || semver.intersects(first.spec.range, second.spec.range)) {
        return [];
      }
      return [
        {
          evidenceIds: [first.id, second.id],
          message: `${describe(first, left.length)} declares ${first.spec.text}, but ${describe(second, right.length)} declares ${second.spec.text}.`,
        },
      ];
    }),
  );
}

function suggest(
  pins: readonly Constrained<NodeVersion>[],
  ranges: readonly Constrained<NodeVersionRange>[],
  evidence: readonly VersionEvidence[],
  localRuntimes: LocalRuntimeReport,
): NodeVersion[] {
  const candidates = [
    ...pins.map((pin) => pin.spec),
    ...ranges.map((item) => parseNodeVersion(semver.minVersion(item.spec.range)?.version ?? "")),
    // The major version of @types/node usually follows the runtime's.
    ...evidence.flatMap((item) =>
      item.source === "types-node" && item.inScope && (item.spec.kind === "range" || item.spec.kind === "version")
        ? [parseNodeVersion(String(semver.minVersion(item.spec.range)?.major ?? ""))]
        : [],
    ),
    ...localRuntimes.runtimes.map((runtime) => runtime.version),
  ];
  const byVersion = new Map(
    candidates.flatMap((version) => (version && version.text !== "0.0.0" ? [[version.text, version] as const] : [])),
  );
  return [...byVersion.values()].slice(0, MAX_SUGGESTIONS);
}

export function evidenceLabel(item: VersionEvidence): string {
  if (item.file === undefined) {
    return item.location;
  }
  return item.line === undefined ? `${item.file} (${item.location})` : `${item.file}:${item.line}`;
}

function describe(item: VersionEvidence, groupSize: number): string {
  return `${evidenceLabel(item)}${groupSize > 1 ? ` and ${groupSize - 1} more` : ""}`;
}

function count(amount: number, noun: string): string {
  return `${amount} ${noun}${amount === 1 ? "" : "s"}`;
}

function isPin(item: VersionEvidence): item is Constrained<NodeVersion> {
  return item.spec.kind === "version";
}

function isRange(item: VersionEvidence): item is Constrained<NodeVersionRange> {
  return item.spec.kind === "range";
}
