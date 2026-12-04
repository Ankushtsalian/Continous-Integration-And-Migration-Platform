import type { MigrationRun, ValidationReport } from "./execution";
import type { LocalRuntime, LocalRuntimeReport } from "./localRuntime";
import type { PlanningState } from "./migrationPlan";
import type { NodeVersion } from "./nodeVersion";
import type { ProjectMetadata } from "./projectMetadata";
import type { ReviewedChange, SourceAnalysis } from "./sourceAnalysis";
import type { TaskAnswers } from "./taskAnswer";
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
  /** `migration`: kept from before CIMP changed the declarations, so that the plan stays the same. */
  readonly origin: "override" | "migration" | "detected" | "none";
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
  /** The automatic changes of the selected plan. */
  readonly codeChanges: readonly ReviewedChange[];
  readonly configurationChanges: readonly ReviewedChange[];
  /** Applied migrations of this workspace, newest first. */
  readonly runs: readonly MigrationRun[];
  /** From earlier task lists for an assistant. */
  readonly answers: TaskAnswers;
  /** Absent until the project was validated in its current state. */
  readonly validation?: ValidationReport;
}

export function reviewedChanges(
  state: Pick<MigrationSessionState, "codeChanges" | "configurationChanges">,
): readonly ReviewedChange[] {
  return [...state.codeChanges, ...state.configurationChanges];
}

/** What one click can change now: everything that was not rejected and does not wait for a later stage. */
export function fixableChanges(changes: readonly ReviewedChange[]): readonly ReviewedChange[] {
  return changes.filter((item) => item.decision !== "rejected" && item.waitsForStage === undefined);
}

/** Approved, and not waiting for a later stage. */
export function applicableChanges(
  state: Pick<MigrationSessionState, "codeChanges" | "configurationChanges">,
): readonly ReviewedChange[] {
  return reviewedChanges(state).filter((item) => item.decision === "approved" && item.waitsForStage === undefined);
}
