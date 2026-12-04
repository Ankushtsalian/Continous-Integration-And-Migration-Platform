import type { LocalRuntime } from "./localRuntime";
import type { MigrationRule, RuleLevel } from "./migrationRule";
import type { NodeVersion } from "./nodeVersion";
import type { CodeChange, SourceUsage } from "./sourceAnalysis";

export type MigrationStrategy = "direct" | "sequential";

export type PlanArea = "runtime" | "configuration" | "dependencies";
export const PLAN_AREAS: readonly PlanArea[] = ["runtime", "configuration", "dependencies"];

export type FindingStatus =
  /** Evidence in the project shows that the change applies. */
  | "affected"
  /** The project was checked and no use was found. */
  | "not-found"
  /** Source analysis has no rule for it, or could not read every file. */
  | "not-checked"
  /** Only a person can decide. */
  | "review";

export interface FindingEvidence {
  readonly detail: string;
  readonly file?: string;
  readonly line?: number;
}

/** An automatic change that this stage needs. See `SourceAnalysis.changes`. */
export interface PlannedCodeChange {
  readonly changeId: string;
  /** The result also runs on the source version of the plan. */
  readonly worksOnSource: boolean;
  /** The result runs on the first version that the plan stops at, so it does not have to wait for its stage. */
  readonly worksAtFirstStop: boolean;
}

export interface ManualCodeTask {
  readonly file: string;
  readonly line: number;
  readonly api: string;
  readonly reason: string;
}

export interface Finding {
  readonly rule: MigrationRule;
  readonly area: PlanArea;
  readonly status: FindingStatus;
  readonly evidence: readonly FindingEvidence[];
  /** What was checked, or what a person has to check. */
  readonly explanation: string;
  readonly usages?: readonly SourceUsage[];
  /** How it was solved before, in this or another project. */
  readonly solutions?: readonly string[];
}

export interface ConfigurationChange {
  readonly file: string;
  readonly location: string;
  readonly line?: number;
  readonly current: string;
  /** Absent when the new value needs a decision. */
  readonly proposed?: string;
  readonly guidance: string;
  /** Present when CIMP can make the change after approval. */
  readonly change?: CodeChange;
}

export type DependencyStatus =
  /** The package's own `engines` range excludes the target. */
  | "excluded"
  /** The range allows the target. This is a statement by its author, not a test result. */
  | "allowed"
  /** No usable local evidence. */
  | "unknown";

export interface DependencyFinding {
  readonly name: string;
  readonly version: string;
  readonly direct: boolean;
  readonly engines: string;
  /** The range excludes the source version too, so the project already ignores it. */
  readonly alreadyExcluded: boolean;
}

export interface DependencyAssessment {
  readonly evidenceSource: string;
  readonly complete: boolean;
  readonly counts: Readonly<Record<DependencyStatus, number>>;
  readonly excluded: readonly DependencyFinding[];
  readonly unknownDirect: readonly string[];
}

export interface ComponentChange {
  readonly name: string;
  readonly from: string;
  readonly to: string;
}

export interface ValidationRequirement {
  readonly title: string;
  readonly availability: "available" | "not-available" | "manual";
  readonly detail: string;
}

/** One upgrade step. A direct plan has exactly one. */
export interface MigrationStage {
  readonly from: NodeVersion;
  readonly to: NodeVersion;
  /** The exact releases that were compared. */
  readonly comparedFrom: string;
  readonly comparedTo: string;
  readonly releaseLines: readonly string[];
  readonly lifecycle: string;
  readonly components: readonly ComponentChange[];
  readonly findings: readonly Finding[];
  /** Each change belongs to the first stage that needs it. */
  readonly codeChanges: readonly PlannedCodeChange[];
  readonly manualCodeTasks: readonly ManualCodeTask[];
  readonly configurationChanges: readonly ConfigurationChange[];
  readonly dependencies?: DependencyAssessment;
  readonly validation: readonly ValidationRequirement[];
  readonly ruleConflicts: readonly string[];
  readonly localRuntimes: readonly LocalRuntime[];
}

export interface PlanSummary {
  readonly affected: number;
  readonly review: number;
  readonly notChecked: number;
  readonly notFound: number;
  /** Breaking changes that are affected, need review or are not checked. */
  readonly openBreaking: number;
  readonly codeChanges: number;
  readonly manualCodeTasks: number;
  readonly configurationChanges: number;
  readonly excludedDependencies: number;
}

export interface MigrationPlan {
  readonly strategy: MigrationStrategy;
  readonly source: NodeVersion;
  readonly target: NodeVersion;
  readonly scope: readonly PlanArea[];
  readonly stages: readonly MigrationStage[];
  readonly summary: PlanSummary;
  readonly affectedFiles: readonly string[];
  readonly risk: RuleLevel;
  readonly risks: readonly string[];
  readonly assumptions: readonly string[];
  /** Parts of the migration for which CIMP has no or only partial knowledge. */
  readonly knowledgeGaps: readonly string[];
}

export interface PlanComparison {
  readonly directStages: number;
  readonly sequentialStages: number;
  readonly sequentialPath: readonly string[];
  /** Changes that matter only at an intermediate stop, not at the target. */
  readonly onlyInSequential: readonly string[];
  readonly observations: readonly string[];
}

export type PlanningState =
  | { readonly status: "unavailable"; readonly reason: string }
  | {
      readonly status: "ready";
      readonly selected: MigrationStrategy;
      readonly plans: Readonly<Record<MigrationStrategy, MigrationPlan>>;
      readonly comparison: PlanComparison;
    };
