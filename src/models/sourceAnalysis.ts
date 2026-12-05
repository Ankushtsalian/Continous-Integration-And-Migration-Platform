import type { RuleLevel } from "./migrationRule";

/** Offsets are UTF-16 positions in the file's decoded text. */
export interface TextEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export type TextSpan = Pick<TextEdit, "start" | "end">;

/**
 * Removes one name from `{ a, b }` in an import or require. Kept separate from
 * plain edits because the commas to remove depend on which other changes of the
 * same list are applied.
 */
export interface BindingRemoval {
  readonly elements: readonly TextSpan[];
  readonly index: number;
  /** What to remove when no name is left. */
  readonly whenEmpty: TextSpan;
  /**
   * The elements are the uses of a module object such as `util`, not names in a list. Nothing
   * is removed until every use is gone, and then only if no other change edits the import.
   */
  readonly onlyWhole?: boolean;
}

/** One reviewable change in one source or configuration file. It is applied completely or not at all. */
export interface CodeChange {
  /** Contains the content hash, so a decision never carries over to changed code. */
  readonly id: string;
  readonly sourceRuleId: string;
  readonly file: string;
  readonly fileHash: string;
  readonly line: number;
  readonly title: string;
  readonly edits: readonly TextEdit[];
  readonly removals: readonly BindingRemoval[];
  /** Insertions that several changes of a file can need. Equal ones are made once. */
  readonly additions?: readonly TextEdit[];
  readonly risk: RuleLevel;
  readonly confidence: RuleLevel;
  readonly availableSince: readonly string[];
  readonly note?: string;
  /** Changes when the fix of the rule changes, so that experience never carries over to another fix. */
  readonly fixKey?: string;
  /** Other files that show what the code means. The change is not valid if they change. */
  readonly reliesOn?: readonly { readonly file: string; readonly hash: string }[];
}

/** A place that uses a changed API. Holds API names only, never source text. */
export interface SourceUsage {
  readonly sourceRuleId: string;
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly api: string;
  readonly certainty: "certain" | "possible";
  readonly changeId?: string;
  /** Why there is no automatic change. */
  readonly manualReason?: string;
  /** The file of the project from which this one got the API. */
  readonly through?: string;
  /** Places in other files that use what this place exports, such as `src/a.js:3`. */
  readonly usedIn?: readonly string[];
}

/** How the files of a project load each other by relative names. */
export interface ProjectLinks {
  readonly importedBy: ReadonlyMap<string, readonly string[]>;
  /** Test files and everything that they load, directly or not. That is not a measured coverage. */
  readonly tested: ReadonlySet<string>;
  readonly hasTests: boolean;
}

/** Independent of source and target versions, so changing those needs no new scan. */
export interface SourceAnalysis {
  readonly analyzedFiles: number;
  readonly skippedFiles: readonly { readonly file: string; readonly reason: string }[];
  readonly usages: readonly SourceUsage[];
  readonly changes: readonly CodeChange[];
  readonly links?: ProjectLinks;
}

export type ChangeDecision = "pending" | "approved" | "rejected";

/** A change that belongs to the current plan, with the developer's decision. */
export interface ReviewedChange {
  /** Its risk and confidence take the project and earlier results into account. */
  readonly change: CodeChange;
  /** Why the confidence is what it is. */
  readonly reasons: readonly string[];
  readonly decision: ChangeDecision;
  /** The result also runs on the source version, so it can be applied before the upgrade. */
  readonly worksOnSource: boolean;
  /** Set when the replacement does not exist yet at the next stop, so the change must not be applied before this stage. */
  readonly waitsForStage?: number;
}
