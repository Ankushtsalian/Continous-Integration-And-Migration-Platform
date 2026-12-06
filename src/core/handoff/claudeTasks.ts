import type { MigrationSessionState } from "../../models/migration";
import type { TaskAnswer } from "../../models/taskAnswer";
import type { Finding, MigrationPlan } from "../../models/migrationPlan";
import type { ProjectLinks } from "../../models/sourceAnalysis";
import { unique } from "../../utils/guards";
import { hashText } from "../../utils/hash";
import { GUIDE_FILE, LEARNED_FILE, shownPath } from "./answers";

/** The id of tasks for test files that fail after files that they load were changed. */
export const TEST_TASK = "test";
/** The second line of a task list names the failing test files, so that its check runs them again. */
const TESTS_LINE = "<!-- cimp-tests ";

/** The failing test files that a task list names. Not trusted further than as relative paths. */
export function readTestFiles(taskFile: string): string[] {
  const line = taskFile.split(/\r?\n/, 3).find((item) => item.startsWith(TESTS_LINE) && item.endsWith(" -->"));
  try {
    const files: unknown = JSON.parse(decodeURIComponent(line?.slice(TESTS_LINE.length, -" -->".length) ?? "[]"));
    // Only paths inside the project: the check runs these files.
    return Array.isArray(files)
      ? files.filter(
          (file): file is string =>
            typeof file === "string" && file !== "" && !/^[/\\]|:|\\/.test(file) && !file.split("/").includes(".."),
        )
      : [];
  } catch {
    // Somebody else can write into the team folder. A broken line names no files.
    return [];
  }
}

/** Test files that failed in the last run of the tests of changed files. */
export function failedTestFiles({ changedTests }: Pick<MigrationSessionState, "changedTests">): string[] {
  return unique(
    (changedTests?.results ?? []).flatMap(({ status, problems = [] }) =>
      status === "failed" ? problems.flatMap(({ file }) => (file === undefined ? [] : [file])) : [],
    ),
  );
}

export const CHECK_FILE = "check.cjs";
/** The id of lint tasks, and of the lint check in validation. */
export const LINT_TASK = "lint";

/** `lint`, or `lint@backend` if several packages have it. */
export function isLintCheck(id: string): boolean {
  return id === LINT_TASK || id.startsWith(`${LINT_TASK}@`);
}
/** The check prints the places that are left, so a long list is not needed here. */
const MAX_PLACES = 25;
const MAX_TEXT = 320;
/** Warnings and notes are many, and most do not apply. */
const MAX_MINOR_TEXT = 150;
const MAX_SOLUTION = 800;
/** A fix must also suit the code that uses it. Reading more than these costs more than it helps. */
const MAX_USERS = 8;
/** With more changed files, a complete search is as cheap. */
const MAX_CHANGED_FILES = 25;

/** What an assistant such as Claude Code needs to work on findings on its own. */
export interface TaskList {
  /** Name inside the task folder. */
  readonly file: string;
  readonly content: string;
  readonly count: number;
  /** Of `count`: changes that CIMP has no check for. Claude searches for them, and most do not apply. */
  readonly searches: number;
  /** Of `count`: entries that only need a review. Marking them as reviewed closes them too. */
  readonly reviews: number;
  /** Short, because it stays in the context for the whole session. Free of characters that a shell or link changes. */
  readonly prompt: string;
}

interface Task {
  /** A rule id, or what the task is about if no rule describes it. */
  readonly id: string;
  readonly text: string;
}

/**
 * Creates the work for one finding, or for everything that needs attention and has no
 * automatic change. Names places and never quotes source code. `path` is the file or folder
 * to which `scanPath` limited the state.
 */
export function createTaskList(state: MigrationSessionState, ruleId?: string, path?: string): TaskList | undefined {
  if (state.planning.status !== "ready") {
    return undefined;
  }
  // Without a team folder the list is only counted: the command asks for the folder before it writes.
  const folder = state.handoverFolder === undefined ? "<team folder>" : shownPath(state.handoverFolder);
  const plan = state.planning.plans[state.planning.selected];
  // Work for a later stage could break the version that the project moves to first.
  const [stage] = plan.stages;
  if (!stage) {
    return undefined;
  }
  // One entry goes to Claude only if it belongs to that first stage, as the dashboard shows.
  const single = ruleId === undefined ? undefined : stage.findings.find(({ rule }) => rule.id === ruleId);
  if (ruleId !== undefined && !single) {
    return undefined;
  }
  const sections = single
    ? [{ title: "Task", tasks: [findingTask(single, true, MAX_TEXT, state.sourceCode.links)], ...(single.status === "not-checked" ? { search: true as const } : {}) }]
    : bulkSections(state, stage);
  const used = sections.filter(({ tasks }) => tasks.length > 0);
  const count = used.reduce((sum, { tasks }) => sum + tasks.length, 0);
  const searches = used.reduce((sum, { tasks, search }) => sum + (search ? tasks.length : 0), 0);
  const toReview = new Set(stage.findings.filter(({ status }) => status === "review").map(({ rule }) => rule.id));
  const reviews = used.reduce((sum, { tasks, search }) => sum + (search ? 0 : tasks.filter(({ id }) => toReview.has(id)).length), 0);
  if (count === 0) {
    return undefined;
  }
  const file = fileName(stage, ruleId, path);
  // Quoted, because the team folder often has spaces, as in "OneDrive - Company".
  const check = `node "${folder}/${CHECK_FILE}" ${file}`;
  let number = 0;
  const tests = single ? [] : failedTestFiles(state);
  const answered = single
    ? []
    : stage.findings.flatMap((finding) => {
        const answer = answerFor(state, finding);
        // A person's review stays in its own file, so a newer list cannot turn it into an answer of Claude.
        return finding.status !== "not-found" && answer && answer.mark !== "reviewed" && !isOutdated(finding, answer)
          ? [{ id: finding.rule.id, answer }]
          : [];
      });
  const lines = [
    `<!-- cimp-tasks scope=${single ? "all" : "manual"}${path === undefined ? "" : ` path=${encodeURIComponent(path)}`} -->`,
    ...(tests.length > 0 ? [`${TESTS_LINE}${encodeURIComponent(JSON.stringify(tests))} -->`] : []),
    `# ${versionsOf(stage)}: ${count === 1 ? "1 task" : `${count} tasks`}`,
    "",
    ...instructions(state, stage, check, folder),
    ...(path === undefined || path === ""
      ? []
      : [`- Work only in \`${oneLine(path).replaceAll("`", "'")}\`. Change another file only if your fix would break it.`]),
    ...used.flatMap(({ title, note, tasks }: Section) => [
      "",
      `## ${title}`,
      ...(note === undefined ? [] : ["", note]),
      "",
      ...tasks.map(({ id, text }) => `- [ ] T${(number += 1)} \`${id}\` ${text}`),
    ]),
    // Kept in the file, so that the next analysis still knows them.
    ...(answered.length > 0 ? ["", "## Answered before", "", "Nothing to do here.", ""] : []),
    ...answered.map(
      ({ id, answer }) =>
        `- [${answer.mark === "person" ? "!" : "x"}] T${(number += 1)} \`${id}\`${answer.note === undefined ? "" : ` (${oneLine(answer.note)})`}`,
    ),
    "",
  ];
  return {
    file,
    content: lines.join("\n"),
    count,
    searches,
    reviews,
    prompt: `Read ${folder}/${file} and follow it. Work through the tasks until its check prints DONE.`,
  };
}

/** `readAnswers` leaves out the lists of a path, because they say nothing about the rest of the project. */
/** One file for each version pair, so that a list for other versions keeps the answers of this one. */
function fileName(stage: Stage, ruleId: string | undefined, path: string | undefined): string {
  if (path !== undefined) {
    return `path-${hashText(JSON.stringify([path, ruleId, versionsOf(stage)])).slice(0, 10)}.md`;
  }
  const name = `tasks-${ruleId === undefined ? "" : `${ruleId}-`}${stage.from.text}-to-${stage.to.text}`;
  return `${name.replace(/[^\w.-]/g, "_")}.md`;
}

interface Section {
  readonly title: string;
  readonly note?: string;
  readonly tasks: readonly Task[];
  /** Its tasks are searches for changes that CIMP cannot check. */
  readonly search?: true;
}

type Stage = MigrationPlan["stages"][number];

function versionsOf({ from, to }: Stage): string {
  return `Node.js ${from.text} to ${to.text}`;
}

/** The answer of an earlier list, unless the code or the versions say something else now. */
export function answerFor(state: MigrationSessionState, { rule, status }: Finding): TaskAnswer | undefined {
  const stage = state.planning.status === "ready" ? state.planning.plans[state.planning.selected].stages[0] : undefined;
  // What works up to Node.js 25 also works at the stop at 16, so a wider list answers a narrower one.
  const answer = stage && (state.answers.get(rule.id) ?? []).find(({ versions }) => covers(versions, stage));
  return answer && (answer.mark !== "done" || status !== "affected") ? answer : undefined;
}

const VERSIONS = /^Node\.js (\S+) to (\S+)$/;

/** True if a list about `versions` covered every release of the stage. */
function covers(versions: string, { from, to }: Stage): boolean {
  const [, first, last] = VERSIONS.exec(versions) ?? [];
  return first !== undefined && last !== undefined && compare(first, from.text, 0) <= 0 && compare(to.text, last, Infinity) <= 0;
}

/** `22` stands for every 22.x release: its missing parts are `missing`. */
function compare(left: string, right: string, missing: number): number {
  const parts = (text: string): number[] => [0, 1, 2].map((index) => Number(text.split(".")[index] ?? missing));
  const [a, b] = [parts(left), parts(right)];
  const index = a.findIndex((value, position) => value !== b[position]);
  return index === -1 ? 0 : (a[index] ?? 0) < (b[index] ?? 0) ? -1 : 1;
}

/**
 * Files were changed since. That does not matter for what a person decides, or for servers.
 * An answer about known places is about their files: a change elsewhere does not open it again.
 * A new place in another file is new, so its file counts as changed too. A search covers the
 * whole project, so there every changed file counts.
 */
export function isOutdated({ rule, usages = [] }: Finding, { mark, changedFiles }: TaskAnswer): boolean {
  if (mark !== "done" || rule.detection.kind === "manual" || changedFiles.length === 0) {
    return false;
  }
  const places = new Set(usages.map(({ file }) => file));
  return places.size === 0 || changedFiles.some((file) => places.has(file));
}

function bulkSections(state: MigrationSessionState, stage: Stage): Section[] {
  // Auto-fix needs no tokens, so whatever it can change is left to it. Rejected changes stay rejected.
  const isManual = ({ usages }: Finding): boolean =>
    usages === undefined || usages.length === 0 || usages.some(({ changeId }) => changeId === undefined);
  const isOpen = (finding: Finding): boolean => {
    const answer = answerFor(state, finding);
    return !answer || isOutdated(finding, answer);
  };
  const open = stage.findings.filter(
    (finding) => (finding.status === "affected" || finding.status === "review") && isManual(finding) && isOpen(finding),
  );
  const isOutside = ({ rule }: Finding): boolean => rule.detection.kind === "manual";
  const search = stage.findings.filter((finding) => finding.status === "not-checked" && isOpen(finding));
  const isBreaking = ({ rule }: Finding): boolean => rule.severity === "breaking";
  const changedFiles = unique(search.flatMap((finding) => answerFor(state, finding)?.changedFiles ?? []));
  const again = changedFiles.length > MAX_CHANGED_FILES ? [] : search.filter((finding) => answerFor(state, finding));
  const unanswered = search.filter((item) => !again.includes(item));
  return [
    { title: "Known places", tasks: open.filter((item) => !isOutside(item)).map((item) => findingTask(item, false, MAX_TEXT, state.sourceCode.links)) },
    {
      title: "Configuration",
      tasks: stage.configurationChanges
        .filter(({ change }) => change === undefined)
        .map(({ file, line, current, guidance }) => ({
          id: "configuration",
          text: `${place(file, line)} has ${oneLine(current)}. ${oneLine(guidance)}`,
        })),
    },
    {
      title: "Packages that do not support the target",
      note: "Find a compatible version in the package's own documentation. Ask before you install anything.",
      tasks: (stage.dependencies?.excluded ?? [])
        .filter(({ direct, alreadyExcluded }) => direct && !alreadyExcluded)
        .map(({ name, version, engines }) => ({
          id: "dependency",
          text: `${oneLine(name)} ${oneLine(version)} supports Node.js ${oneLine(engines)}`,
        })),
    },
    {
      title: "To search for",
      search: true,
      note: "CIMP has no check for these. Search for all of them together, then tick them in one edit and run the check once. Most do not apply.",
      tasks: unanswered.filter(isBreaking).map((item) => findingTask(item, false)),
    },
    {
      title: "To search for: warnings and notes",
      search: true,
      note: "The same, in one more pass. This code still works on the target, so change it only where the replacement is simple and does the same. Otherwise use `[!]`.",
      tasks: unanswered.filter((item) => !isBreaking(item)).map((item) => findingTask(item, false, MAX_MINOR_TEXT)),
    },
    {
      title: "To search for again",
      search: true,
      note: `Answered before. Look only at the files that were changed since: ${changedFiles.map((file) => oneLine(file)).join(", ")}`,
      tasks: again.map((item) => findingTask(item, false, isBreaking(item) ? MAX_TEXT : MAX_MINOR_TEXT)),
    },
    {
      title: "Environment",
      note: "Look only at Docker, CI and deployment files. If they do not answer it, mark the task for a person.",
      tasks: open.filter(isOutside).map((item) => findingTask(item, false)),
    },
    {
      title: "Failing tests",
      note: "These test files fail after Auto-fix or Claude changed files that they load. Run each one alone to see why, and fix the cause in the changed code. Change a test only if it checks behavior that the target version changed on purpose, and say so in the note. Never skip, delete or weaken a test. The check runs these tests again, and the tests of every file that you change.",
      tasks: failedTestFiles(state).map((file) => ({ id: TEST_TASK, text: `${oneLine(file)} fails after the changes` })),
    },
    {
      title: "Lint",
      note: "ESLint failed in the last validation. Fix the code, not the ESLint configuration, and do not add disable comments. The check runs ESLint on these files and on every file you change.",
      tasks: lintTasks(state),
    },
  ];
}

/** One task for each ESLint rule that failed in the last validation: new problems, or all if nothing is known from before. */
function lintTasks({ lint = [] }: MigrationSessionState): Task[] {
  const failed = lint.filter(({ id, status }) => isLintCheck(id) && status === "failed");
  const problems = failed.flatMap(({ problems = [], comparison }) =>
    problems.filter(({ file, isNew }) => file !== undefined && (comparison !== "failed-before" || isNew)),
  );
  const byRule = new Map<string, string[]>();
  for (const { code, file = "", line } of problems) {
    byRule.set(code, unique([...(byRule.get(code) ?? []), place(file, line)]));
  }
  return [...byRule].map(([code, places]) => ({
    id: LINT_TASK,
    text: `${oneLine(code)} at ${places.slice(0, MAX_PLACES).join(", ")}${places.length > MAX_PLACES ? ` and ${places.length - MAX_PLACES} more` : ""}`,
  }));
}

function instructions({ metadata }: MigrationSessionState, stage: Stage, check: string, folder: string): string[] {
  const { analyzedPackages, packageManifest } = metadata;
  const scripts = ["build", "lint", "test"].filter((name) => packageManifest.scripts.includes(name));
  const folders = analyzedPackages.map((directory) => directory || "the root");
  return [
    `Make this project work on Node.js ${stage.to.text} without changing what it does. This file is your memory: keep progress here, not in the chat. It is in the team folder of CIMP, outside the project, and so are the files next to it. Do not create them in the project.`,
    "",
    "## Loop",
    "",
    "1. Take the first task with `[ ]`.",
    "2. Read only about 30 lines around each place. Read more only if a fix needs it.",
    "3. Make the smallest fix that keeps the behavior, also for callers.",
    "4. Change the box to `[x]` and add a few words in parentheses right after the rule id, as in ``- [x] T1 `DEP0001` (not used)``, or what you changed.",
    `5. Run \`${check}\`. It is fast and prints what is left and the next task. It lets the project's ESLint fix what it can in the files you changed, then lints as the Lint check of CIMP does: fix each \`LINT\` line it prints in the code, without disabling the rule.`,
    "6. If it still reports the task, try another way. After 3 attempts use `[!]` and write why.",
    "7. Repeat until it prints DONE. Do not stop between tasks to report. Before DONE, it runs the tests that load the files you changed: fix each `TEST FAILED` line it prints, starting with the command it names.",
    "",
    scripts.length > 0
      ? `Then run the scripts ${scripts.join(", ")} where they exist (packages: ${folders.join(", ")}). Fix what your changes broke. At most 3 rounds. If a script changed files, for example a formatter, run the check again until it prints DONE.`
      : "Then say that the project has no tests, and name what to try by hand.",
    `Before DONE, write down every fix of a known place in ${folder}/${LEARNED_FILE}, so that CIMP makes it without you next time, in every project of the team. Read ${folder}/${GUIDE_FILE} once for this. It is easiest if you plan the fix as one function with the arguments of the old API. The check tests the file.`,
    "End with at most 8 lines: what changed, what needs a person, and test results.",
    "",
    "## Rules",
    "",
    "- `[!]` means that a person decides. Use it if a fix would make stored data, hashes or tokens unreadable, weaken security, or change a public API.",
    "- Never open `.env` files, keys or other secrets. Do not edit `node_modules`, lockfiles or build output.",
    "- Leave version declarations such as `.nvmrc` and `engines` alone, unless a task names them. CIMP changes them.",
    "- Ask before you install packages. Do not commit. Do not turn off tests or checks.",
    "- A place can be a false alarm, because some are matched by name only. Then tick it and say so. If the check still reports it, use `[!]`.",
    "- Save tokens: no subagents, no web search unless you are stuck, no repeated reading, no quoted code in the chat.",
  ];
}

function findingTask(
  { rule, evidence, usages, solutions = [] }: Finding,
  withAutomatic: boolean,
  maximum = MAX_TEXT,
  links?: ProjectLinks,
): Task {
  const own = (usages ?? []).filter(({ changeId }) => withAutomatic || changeId === undefined);
  // Exact places if the API itself is passed on, or else the files that load the one to change.
  const exact = unique(own.flatMap(({ usedIn = [] }) => usedIn));
  const users = exact.length > 0 ? exact : unique(own.flatMap(({ file }) => links?.importedBy.get(file) ?? []));
  const callers =
    users.length === 0
      ? ""
      : ` ${exact.length > 0 ? "Used in" : "Loaded by"}: ${groupByFile(users.slice(0, MAX_USERS).map((item) => oneLine(item)))}${users.length > MAX_USERS ? ` and ${users.length - MAX_USERS} more` : ""}.`;
  const places = unique(
    usages && usages.length > 0
      ? own.map(({ file, line }) => place(file, line))
      : evidence.flatMap(({ file, line }) => (file === undefined ? [] : [place(file, line)])),
  );
  const listed = groupByFile(places.slice(0, MAX_PLACES));
  const more = places.length > MAX_PLACES ? ` and ${places.length - MAX_PLACES} more` : "";
  // Generated rules have the details in the description only.
  const { guidance } = rule.transformation;
  const advice = /as described\.$/.test(guidance) ? rule.description : guidance;
  const target = "target" in rule.detection && places.length === 0 ? ` About: ${oneLine(rule.detection.target)}.` : "";
  return {
    id: rule.id,
    text: `${rule.severity}: ${oneLine(rule.title)}. ${oneLine(advice, maximum)}.${target}${listed === "" ? "" : ` At: ${listed}${more}${callers === "" ? "" : `.${callers}`}`}${solutions.map((item) => ` Known solution: ${oneLine(item, listed === "" ? maximum : MAX_SOLUTION)}.`).join("")}`,
  };
}

/** `a.js:3` and `a.js:9` become `a.js:3,9`. */
function groupByFile(places: readonly string[]): string {
  const files = new Map<string, string[]>();
  for (const item of places) {
    const [, file = item, line] = /^(.*):(\d+)$/.exec(item) ?? [];
    files.set(file, [...(files.get(file) ?? []), ...(line === undefined ? [] : [line])]);
  }
  return [...files].map(([file, lines]) => (lines.length > 0 ? `${file}:${lines.join(",")}` : file)).join("; ");
}

function place(file: string, line: number | undefined): string {
  return line === undefined ? oneLine(file) : `${oneLine(file)}:${line}`;
}

/** Text from a project or a rule pack must not be able to add lines, and so instructions or tasks. */
function oneLine(text: string, maximum = MAX_TEXT): string {
  const flat = text.replace(/[\s\p{Cc}]+/gu, " ").replace(/<!--|-->/g, "").trim().replace(/\.$/, "");
  return flat.length > maximum ? `${flat.slice(0, maximum)}...` : flat;
}
