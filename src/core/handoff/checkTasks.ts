import type { SourceUsage } from "../../models/sourceAnalysis";
import { GUIDE_FILE, LEARNED_FILE } from "./answers";
import type { SourceRule } from "../../models/sourceRule";
import { contains } from "../path-scan/pathScan";

const TASK = /^\s*- \[([ xX!])\] (T\d+) `([^`]+)`/;
/** Only the first line can limit the list. */
const PATH = /^<!-- cimp-tasks scope=\w+ path=(\S*) -->/;
const MAX_LINES = 15;

export interface TaskCheck {
  readonly done: boolean;
  /** Short, because an assistant reads it again after every task. */
  readonly output: string;
}

/** Compares the ticked boxes of a task file with what the source code still contains. */
export function checkTasks(
  taskFile: string,
  usages: readonly SourceUsage[],
  sourceRulesFor: (ruleId: string) => readonly SourceRule[],
  /** Other things to fix first, one line for each. */
  problems: readonly string[],
  /** Migration rules for which a reusable fix was written down, or a reason why not. */
  covered: ReadonlySet<string>,
  /** The folder of the task list, as the assistant reads it. */
  folder = ".",
): TaskCheck {
  const tasks = taskFile.split(/\r?\n/).flatMap((line) => {
    const [, box, id, ruleId] = TASK.exec(line) ?? [];
    return box !== undefined && id !== undefined && ruleId !== undefined ? [{ box: box.toLowerCase(), id, ruleId, hasPlaces: line.includes(" At: ") }] : [];
  });
  if (tasks.length === 0) {
    return { done: false, output: "The task file has no tasks. Create it again in CIMP." };
  }
  // In a list of everything, places with an automatic change are left to CIMP.
  const withAutomatic = taskFile.includes("cimp-tasks scope=all");
  const path = decodeURIComponent(PATH.exec(taskFile)?.[1] ?? "");
  const left = tasks.map((task) => {
    const ids = new Set(sourceRulesFor(task.ruleId).map((rule) => rule.id));
    const places = usages.filter(
      (usage) =>
        ids.has(usage.sourceRuleId) && contains(path, usage.file) && usage.certainty === "certain" && (withAutomatic || usage.changeId === undefined),
    );
    return { ...task, places };
  });
  const describe = ({ id, ruleId, places }: (typeof left)[number]): string =>
    `${id} ${ruleId}${places.length > 0 ? `: ${places.slice(0, MAX_LINES).map(({ file, line, api }) => `${file}:${line} ${api}`).join("; ")}${places.length > MAX_LINES ? ` and ${places.length - MAX_LINES} more` : ""}` : ""}`;

  const tickedTooEarly = left.filter(({ box, places }) => box === "x" && places.length > 0);
  const open = left.filter(({ box }) => box === " ");
  const blocked = left.filter(({ box }) => box === "!");
  const [next] = open;
  const finished = problems.length === 0 && tickedTooEarly.length === 0 && !next;
  // Asked for last, when all fixes are known.
  const unwritten = finished
    ? left.filter(({ box, ruleId, hasPlaces }) => box === "x" && hasPlaces && sourceRulesFor(ruleId).length > 0 && !covered.has(ruleId))
    : [];
  if (unwritten.length > 0) {
    return {
      done: false,
      output: `WRITE DOWN in ${folder}/${LEARNED_FILE}, as ${folder}/${GUIDE_FILE} says: ${unwritten.map(({ id, ruleId }) => `${id} ${ruleId}`).join(", ")}`,
    };
  }
  if (finished) {
    return {
      done: true,
      output: `DONE. ${tasks.length - blocked.length} tasks finished, ${blocked.length} need a person${blocked.length > 0 ? `: ${blocked.map(({ id }) => id).join(", ")}` : ""}.`,
    };
  }
  return {
    done: false,
    output: [
      ...problems.slice(0, MAX_LINES),
      ...tickedTooEarly.slice(0, MAX_LINES).map((task) => `STILL THERE ${describe(task)}`),
      ...(next ? [`NEXT ${describe(next)}`] : []),
      `${open.length + tickedTooEarly.length} of ${tasks.length} tasks left.`,
    ].join("\n"),
  };
}
