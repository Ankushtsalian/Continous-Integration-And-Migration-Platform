export type VersionPrecision = "major" | "minor" | "patch";

/** A Node.js version as a developer writes it: `22`, `22.15` or `22.15.0`. */
export interface NodeVersion {
  readonly kind: "version";
  readonly precision: VersionPrecision;
  readonly major: number;
  readonly minor?: number;
  readonly patch?: number;
  /** Canonical text without a `v` prefix or wildcard segments. */
  readonly text: string;
  /** Normalized semver range covering every release this version can mean. */
  readonly range: string;
}

/** A constraint that admits several versions, such as `>=14 <21` or a CI matrix. */
export interface NodeVersionRange {
  readonly kind: "range";
  readonly text: string;
  readonly range: string;
}

/** A moving alias such as `lts/*` whose meaning depends on when it is evaluated. */
export interface FloatingVersion {
  readonly kind: "floating";
  readonly text: string;
  readonly reason: string;
}

/** A declaration that exists but cannot be evaluated from local files. */
export interface UnresolvedVersion {
  readonly kind: "unresolved";
  readonly text: string;
  readonly reason: string;
}

export type NodeVersionSpec =
  | NodeVersion
  | NodeVersionRange
  | FloatingVersion
  | UnresolvedVersion;
