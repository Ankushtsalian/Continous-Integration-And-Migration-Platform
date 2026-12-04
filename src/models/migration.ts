import type { LocalRuntime, LocalRuntimeReport } from "./localRuntime";
import type { PlanningState } from "./migrationPlan";
import type { NodeVersion } from "./nodeVersion";
import type { ProjectMetadata } from "./projectMetadata";
import type { ReviewedChange, SourceAnalysis } from "./sourceAnalysis";
import type { SourceVersionDetection } from "./versionEvidence";

export type LifecyclePhase =
  | "current"
  | "active-lts"
  | "maintenance"
  | "end-of-life"
  | "not-yet-released"
  /** The bundled catalog has no schedule for this line. */
  | "unknown";

export type MigrationDirection =
  | "upgrade"
  | "downgrade"
  | "same-version"
  /** Same release line, but too imprecise to order (for example 18 and 18.20.1). */
  | "same-line"
  | "source-unknown";

export interface TargetAssessment {
  readonly version: NodeVersion;
  readonly lifecycle: LifecyclePhase;
  readonly lifecycleDetail: string;
  /** `unverified`: newer than the bundled catalog, so it may or may not exist. */
  readonly existence: "published" | "unverified";
  readonly localRuntimes: readonly LocalRuntime[];
  readonly direction: MigrationDirection;
  /** Known release lines after the source, up to and including the target. */
  readonly releaseLinesCrossed: readonly string[];
  readonly notices: readonly string[];
}

export interface SourceSelection {
  readonly version?: NodeVersion;
  readonly origin: "override" | "detected" | "none";
}

/** Immutable snapshot that UI adapters render. */
export interface MigrationSessionState {
  readonly workspaceRoot: string;
  readonly metadata: ProjectMetadata;
  readonly detection: SourceVersionDetection;
  readonly localRuntimes: LocalRuntimeReport;
  readonly source: SourceSelection;
  readonly target?: TargetAssessment;
  readonly planning: PlanningState;
  readonly sourceCode: SourceAnalysis;
  /** The automatic changes of the selected plan. Approval does not apply them. */
  readonly codeChanges: readonly ReviewedChange[];
}
