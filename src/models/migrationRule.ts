export type RuleCategory =
  | "removed-api"
  | "deprecated-api"
  | "behavior"
  | "default"
  | "cli-flag"
  | "module-system"
  | "crypto"
  | "native"
  | "platform"
  | "toolchain";

export type RuleSeverity = "breaking" | "warning" | "info";
export type RuleLevel = "high" | "medium" | "low";

/** How to find out whether a project is affected. Each kind has one detector. */
export type RuleDetection =
  | { readonly kind: "runtime-flag"; readonly flags: readonly string[] }
  | { readonly kind: "dependency"; readonly package: string; readonly versions: string }
  | { readonly kind: "native-addon" }
  /** An npm lockfile that npm 5 or 6 wrote. */
  | { readonly kind: "old-npm-lockfile" }
  | { readonly kind: "tool"; readonly name: string }
  | { readonly kind: "project-file"; readonly names: readonly string[] }
  /** `node <command>`, such as `node debug`, in package scripts and Dockerfiles. */
  | { readonly kind: "node-command"; readonly commands: readonly string[] }
  /** Something in "exports" or "imports" of the analyzed package.json files. */
  | { readonly kind: "package-exports"; readonly check: "folder-mapping" }
  /** Needs source-code analysis, which arrives with the codemod engine. */
  | { readonly kind: "source-code"; readonly target: string }
  /** Cannot be decided from project files at all. */
  | { readonly kind: "manual"; readonly target: string };

/** Only manual guidance exists so far. Automated kinds arrive with the codemod engine. */
export interface RuleTransformation {
  readonly kind: "manual";
  readonly guidance: string;
}

export interface MigrationRule {
  readonly id: string;
  readonly packId: string;
  readonly title: string;
  readonly description: string;
  readonly category: RuleCategory;
  /**
   * Exact releases in which the change first appears: one per release line when
   * it was backported. Together with `until` this defines the source and target
   * ranges: the rule applies when the target has the change and the source does not.
   */
  readonly effectiveIn: readonly string[];
  /** Releases in which the change was taken back. */
  readonly until?: readonly string[];
  readonly severity: RuleSeverity;
  readonly confidence: RuleLevel;
  readonly risk: RuleLevel;
  readonly detection: RuleDetection;
  readonly transformation: RuleTransformation;
  readonly validation: readonly string[];
  readonly rollback: string;
  readonly references: readonly string[];
  /** Rules that are redundant when this one applies, such as a warning before a removal. */
  readonly supersedes: readonly string[];
  /** Rules that must be handled first. */
  readonly requires: readonly string[];
  readonly conflictsWith: readonly string[];
}

export interface KnowledgeCoverage {
  readonly area: string;
  readonly fromLine: string;
  readonly toLine: string;
  readonly completeness: "complete" | "curated";
  readonly note: string;
}

export interface RulePack {
  readonly id: string;
  readonly title: string;
  readonly retrievedOn: string;
  readonly sources: readonly string[];
  readonly coverage: KnowledgeCoverage;
  readonly rules: readonly MigrationRule[];
}
