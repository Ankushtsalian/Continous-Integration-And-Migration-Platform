import type { NodeVersion, NodeVersionSpec } from "./nodeVersion";

export type EvidenceSource =
  | "engines"
  | "dev-engines"
  | "volta"
  | "types-node"
  | "nvmrc"
  | "node-version-file"
  | "tool-versions"
  | "dockerfile"
  | "docker-compose"
  | "ci"
  | "deployment"
  | "local-runtime";

/**
 * `declaration`: the project states which Node.js version it uses.
 * `hint`: circumstantial (type definitions, what this machine has installed).
 * Hints are reported, but never decide the version or create a conflict.
 */
export type EvidenceRole = "declaration" | "hint";

/** What a configuration parser found, before version semantics are applied. */
export interface VersionDeclaration {
  readonly source: EvidenceSource;
  readonly role: EvidenceRole;
  /** Where in the file: a key path such as `jobs.test.container`. */
  readonly location: string;
  readonly line?: number;
  /** More than one value means alternatives, such as a CI matrix. */
  readonly values: readonly string[];
  /** Set when the value depends on something not present in the file. */
  readonly unresolvedReason?: string;
}

/** Where a file states a version, if replacing exactly this text changes the declaration and nothing else. */
export interface VersionPosition {
  readonly start: number;
  readonly end: number;
  readonly line: number;
  /** Indexes of all declarations in the file that this place decides. */
  readonly declarations: readonly number[];
  /** Not part of a longer or quoted value, so YAML can read it as a number. */
  readonly plainNumber: boolean;
}

export interface VersionEvidence {
  readonly id: string;
  readonly source: EvidenceSource;
  readonly role: EvidenceRole;
  /** Workspace-relative path; absent for evidence that is not from a file. */
  readonly file?: string;
  readonly location: string;
  readonly line?: number;
  readonly spec: NodeVersionSpec;
  readonly position?: VersionPosition;
  /** Hash of the file's text, to which `position` refers. */
  readonly fileHash?: string;
  /** False when it belongs to a different package in the workspace. */
  /** Whether it helps to decide the source version. Declarations of other packages do not. */
  readonly inScope: boolean;
}

export interface VersionConflict {
  readonly evidenceIds: readonly [string, string];
  readonly message: string;
}

export type Confidence = "high" | "medium" | "low" | "none";

export type DetectionStatus =
  /** Declarations agree on a version. */
  | "detected"
  /** Declarations contradict each other; the developer must decide. */
  | "conflict"
  /** Only ranges were found, so no single version can be claimed. */
  | "range-only"
  /** Nothing usable was found. */
  | "undetermined";

export interface SourceVersionDetection {
  readonly status: DetectionStatus;
  /** Present only when `status` is `detected`. */
  readonly version?: NodeVersion;
  readonly confidence: Confidence;
  readonly explanation: string;
  readonly evidence: readonly VersionEvidence[];
  readonly conflicts: readonly VersionConflict[];
  /** Versions worth offering for a manual override. Never applied automatically. */
  readonly suggestions: readonly NodeVersion[];
  readonly warnings: readonly string[];
}
