import semver from "semver";
import type { NodeVersion, NodeVersionSpec } from "../../models/nodeVersion";
import type { ReleaseCatalog } from "../contracts";

const VERSION_PATTERN = /^[vV]?(\d{1,4})(?:\.(\d{1,4}|[xX*])(?:\.(\d{1,4}|[xX*]))?)?$/;
const FLOATING_ALIASES = new Set(["lts", "lts/*", "node", "current", "latest", "stable"]);
const MAX_TEXT_LENGTH = 120;

/** Parses `22`, `v22.15`, `22.x` or `22.15.0`. Returns undefined for anything else. */
export function parseNodeVersion(input: string): NodeVersion | undefined {
  const match = VERSION_PATTERN.exec(input.trim());
  if (!match) {
    return undefined;
  }
  const major = Number(match[1]);
  const minor = toNumber(match[2]);
  const patch = toNumber(match[3]);
  if (minor === undefined) {
    // `22.x.3` has no meaning.
    return patch === undefined ? build("major", [major]) : undefined;
  }
  return patch === undefined ? build("minor", [major, minor]) : build("patch", [major, minor, patch]);
}

/** Interprets a version string found in project configuration. */
export function parseNodeVersionSpec(raw: string, catalog: ReleaseCatalog): NodeVersionSpec {
  const trimmed = raw.trim();
  const text = trimmed.slice(0, MAX_TEXT_LENGTH);
  if (trimmed.length > MAX_TEXT_LENGTH) {
    return { kind: "unresolved", text, reason: "The value is too long to be a version." };
  }
  const version = parseNodeVersion(text);
  if (version) {
    return version;
  }

  const alias = text.toLowerCase();
  if (FLOATING_ALIASES.has(alias) || /^lts\/-\d+$/.test(alias)) {
    return { kind: "floating", text, reason: "This alias points to a different release over time." };
  }
  const line = catalog.lineByCodename(alias.replace(/^lts\//, ""));
  const lineVersion = line && parseNodeVersion(line.id);
  if (lineVersion) {
    return lineVersion;
  }

  const range = text === "" ? null : semver.validRange(text);
  if (range === null) {
    return { kind: "unresolved", text, reason: "This is not a version, range or alias that CIMP recognizes." };
  }
  if (range === "*") {
    return { kind: "floating", text, reason: "This accepts any Node.js version." };
  }
  return { kind: "range", text, range };
}

/** Combines alternatives, such as CI matrix entries, into one constraint. */
export function combineAlternatives(specs: readonly NodeVersionSpec[]): NodeVersionSpec {
  const [first] = specs;
  if (!first) {
    return { kind: "unresolved", text: "", reason: "No version value was found." };
  }
  if (specs.length === 1) {
    return first;
  }
  const text = specs
    .map((spec) => spec.text)
    .join(", ")
    .slice(0, MAX_TEXT_LENGTH);
  const ranges = specs.flatMap((spec) => (spec.kind === "version" || spec.kind === "range" ? [spec.range] : []));
  // With a moving or unknown alternative the set is open-ended, so it cannot contradict anything.
  return ranges.length === specs.length
    ? { kind: "range", text, range: ranges.join(" || ") }
    : { kind: "unresolved", text, reason: "At least one alternative has no fixed version." };
}

/** The release line identifier: the major, or `0.minor` before Node.js 4. */
export function releaseLineId(version: NodeVersion): string | undefined {
  if (version.major > 0) {
    return String(version.major);
  }
  return version.minor === undefined ? undefined : `0.${version.minor}`;
}

/** Orders versions by the segments both define; 0 means equal or not comparable. */
export function compareVersions(left: NodeVersion, right: NodeVersion): number {
  const pairs = [
    [left.major, right.major],
    [left.minor, right.minor],
    [left.patch, right.patch],
  ] as const;
  for (const [a, b] of pairs) {
    if (a === undefined || b === undefined) {
      return 0;
    }
    if (a !== b) {
      return a - b;
    }
  }
  return 0;
}

function build(precision: NodeVersion["precision"], segments: readonly number[]): NodeVersion {
  const [major = 0, minor, patch] = segments;
  const text = segments.join(".");
  return {
    kind: "version",
    precision,
    major,
    ...(minor === undefined ? {} : { minor }),
    ...(patch === undefined ? {} : { patch }),
    text,
    range: new semver.Range(text).range,
  };
}

function toNumber(segment: string | undefined): number | undefined {
  return segment === undefined || /^[xX*]$/.test(segment) ? undefined : Number(segment);
}
