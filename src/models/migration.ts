import type { MigrationRun, ValidationReport, ValidationResult } from "./execution";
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
  /** The folder in the team folder for the work of an assistant. Absent without a team folder. */
  readonly handoverFolder?: string;
  /** Absent until the project was validated in its current state. */
  readonly validation?: ValidationReport;
  /**
   * The lint results of the last validation. Kept when the code changes, unlike `validation`,
   * because the work for an assistant comes from them and its check runs ESLint again anyway.
   */
  readonly lint?: readonly ValidationResult[];
  /**
   * The last run of the tests that load files that Auto-fix or Claude changed. Kept when the
   * code changes, like `lint`, because the work for an assistant comes from it.
   */
  readonly changedTests?: { readonly finishedAt: string; readonly results: readonly ValidationResult[] };
  /** What the project's own checks said before the first change for this target. */
  readonly baseline?: ValidationReport;
}

/** False once files were changed for the next stop. A check would then not show the state before. */
export function canCheckBefore({ planning, target, runs }: Pick<MigrationSessionState, "planning" | "target" | "runs">): boolean {
  const stop = (planning.status === "ready" ? planning.plans[planning.selected].stages[0]?.to : undefined) ?? target?.version;
  return stop !== undefined && !runs.some((run) => run.target === stop.text && run.files.some((file) => !file.restored));
}

/** The work of an assistant that was not reviewed yet. */
export function openHandover({ runs }: Pick<MigrationSessionState, "runs">): MigrationRun | undefined {
  return runs.find((run) => run.status === "open");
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

/** What "approve low and medium risk" takes: still pending, not high risk, and not waiting for a later stage. */
export function approvableChanges(changes: readonly ReviewedChange[]): readonly ReviewedChange[] {
  return changes.filter(({ change, decision, waitsForStage }) => decision === "pending" && change.risk !== "high" && waitsForStage === undefined);
}

/** Approved, and not waiting for a later stage. */
export function applicableChanges(
  state: Pick<MigrationSessionState, "codeChanges" | "configurationChanges">,
): readonly ReviewedChange[] {
  return reviewedChanges(state).filter((item) => item.decision === "approved" && item.waitsForStage === undefined);
}

/**
 * Source files that Auto-fix or an assistant changed and that were not restored, including
 * what an open handover changed so far.
 */
export function changedSourceFiles({ runs, metadata }: Pick<MigrationSessionState, "runs" | "metadata">): string[] {
  const sources = new Set(metadata.files.sourceFiles);
  const changed = runs
    .filter((run) => run.status === "applied" || run.status === "open")
    .flatMap((run) => run.files.filter((file) => !file.restored && sources.has(file.path)).map((file) => file.path));
  return [...new Set(changed)].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}
