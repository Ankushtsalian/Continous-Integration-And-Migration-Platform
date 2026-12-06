/** What an assistant such as Claude Code wrote into a task list about one rule. */
export interface TaskAnswer {
  /** `person`: the assistant left the decision to a person. `reviewed`: a person looked at it and closed it. */
  readonly mark: "done" | "person" | "reviewed";
  readonly note?: string;
  /** The versions that the list was about, such as `Node.js 14.21.3 to 24`. */
  readonly versions: string;
  /** Source files that were changed after the answer, so it may not cover them. */
  readonly changedFiles: readonly string[];
}

/** By id of the migration rule, newest first. Lists for other versions keep their own answers. */
export type TaskAnswers = ReadonlyMap<string, readonly TaskAnswer[]>;
