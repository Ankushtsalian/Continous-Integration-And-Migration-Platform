import path from "node:path";
import { isTestFile } from "../codemod/moduleGraph";
import type { ProjectLinks } from "../models/sourceAnalysis";
import { asRecord, byText } from "../utils/guards";
import { findInstalled } from "./localTools";
import type { ProcessResult, ProcessRunner } from "./processRunner";

const MINUTE = 60_000;
/** A longer command line fails on Windows. The rest is named, so nobody thinks that it passed. */
export const MAX_TEST_FILES = 100;

/**
 * Test files that load one of the changed files, directly or through other files, and changed
 * test files themselves. Found by name and by what files load: that is not a measured coverage.
 */
export function relatedTests(changed: readonly string[], links: ProjectLinks | undefined): string[] {
  const found = new Set<string>();
  const seen = new Set(changed);
  const queue = [...changed];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    if (isTestFile(file)) {
      found.add(file);
    }
    for (const importer of links?.importedBy.get(file) ?? []) {
      if (!seen.has(importer)) {
        seen.add(importer);
        queue.push(importer);
      }
    }
  }
  return [...found].sort(byText);
}

export type TestRunnerName = "Jest" | "Vitest" | "Mocha" | "Node.js test runner";

/** How to run some test files of a package with the runner that it uses. */
export interface TestRunner {
  readonly name: TestRunnerName;
  /** The file of the installed runner, which Node.js starts. Absent for the runner of Node.js itself. */
  readonly program?: string;
  /** Node.js prints no report that names failed files, so each file runs alone. */
  readonly perFile: boolean;
  /** As the developer would type it, for the report. */
  readonly command: string;
  args(files: readonly string[]): string[];
  /** The failed files, as absolute paths, or undefined if the output does not say. */
  failed(stdout: string): string[] | undefined;
}

const NODE_TEST = /\bnode(?:\.exe)?\s(?:[^&|;]*\s)?--test(?:\s|$)/;

/** Runners that are started from their own package, in the order in which an unclear script is checked. */
const INSTALLED: readonly {
  readonly name: Exclude<TestRunnerName, "Node.js test runner">;
  readonly script: RegExp;
  readonly segments: readonly string[];
  readonly create: (program: string) => TestRunner;
}[] = [
  {
    name: "Vitest",
    script: /\bvitest\b/,
    segments: ["vitest", "vitest.mjs"],
    create: (program) => ({
      name: "Vitest",
      program,
      perFile: false,
      command: "vitest run <files>",
      args: (files) => ["run", "--reporter=json", ...files],
      failed: jestLike,
    }),
  },
  {
    name: "Jest",
    script: /\bjest\b/,
    segments: ["jest", "bin", "jest.js"],
    create: (program) => ({
      name: "Jest",
      program,
      perFile: false,
      command: "jest --runTestsByPath <files>",
      args: (files) => ["--ci", "--json", "--runTestsByPath", ...files],
      failed: jestLike,
    }),
  },
  {
    name: "Mocha",
    script: /\bmocha\b/,
    segments: ["mocha", "bin", "mocha.js"],
    create: (program) => ({
      name: "Mocha",
      program,
      perFile: false,
      command: "mocha <files>",
      args: (files) => ["--reporter", "json", ...files],
      failed: (stdout) => {
        const { failures } = asRecord(readJson(stdout));
        return Array.isArray(failures)
          ? failures.flatMap((item: unknown) => {
              const { file } = asRecord(item);
              return typeof file === "string" ? [file] : [];
            })
          : undefined;
      },
    }),
  },
];

const NODE_RUNNER: TestRunner = {
  name: "Node.js test runner",
  perFile: true,
  command: "node --test <file>",
  args: (files) => ["--test", ...files],
  failed: () => undefined,
};

/**
 * The runner of a package: the one that its test script names, or else the only one that is
 * installed. Undefined if CIMP cannot run single files with it.
 */
export async function findTestRunner(root: string, directory: string, testScript: string | undefined): Promise<TestRunner | undefined> {
  const script = testScript ?? "";
  const named = INSTALLED.find((item) => item.script.test(script));
  if (named) {
    const program = await findInstalled(root, directory, ...named.segments);
    return program === undefined ? undefined : named.create(program);
  }
  if (NODE_TEST.test(script)) {
    return NODE_RUNNER;
  }
  for (const item of INSTALLED) {
    const program = await findInstalled(root, directory, ...item.segments);
    if (program !== undefined) {
      return item.create(program);
    }
  }
  return undefined;
}

export interface TestRun {
  readonly passed: boolean;
  /** Relative to the workspace root, with forward slashes. */
  readonly failed: readonly string[];
  /** Set when the runner stopped, or could not start. */
  readonly problem?: "timeout" | "not-started";
}

/**
 * Runs the test files of one package on one runtime. If the runner fails without naming
 * files, all of them count as failed: a broken setup must not look like a pass.
 */
export async function runTests(request: {
  readonly root: string;
  /** The package folder, relative to the root. */
  readonly directory: string;
  /** Relative to the root, with forward slashes. */
  readonly files: readonly string[];
  readonly runner: TestRunner;
  readonly executable: string;
  readonly run: ProcessRunner;
  readonly signal?: AbortSignal | undefined;
  readonly onOutput?: ((text: string) => void) | undefined;
}): Promise<TestRun> {
  const { root, directory, files, runner, executable, run, signal, onOutput } = request;
  const cwd = path.join(root, directory);
  const relative = (file: string): string => path.relative(cwd, path.join(root, file)).split(path.sep).join("/");
  const start = (group: readonly string[]): Promise<ProcessResult> =>
    run({
      executable,
      args: [...(runner.program === undefined ? [] : [runner.program]), ...runner.args(group.map(relative))],
      cwd,
      timeoutMs: 15 * MINUTE,
      signal,
      onOutput,
    });
  const groups = runner.perFile ? files.map((file) => [file]) : [files];
  const failed = new Set<string>();
  let problem: TestRun["problem"];
  for (const group of groups) {
    const result = await start(group);
    problem ??= result.problem;
    if (result.exitCode === 0) {
      continue;
    }
    const named = runner.failed(result.stdout)?.map((file) => path.relative(root, path.resolve(cwd, file)).split(path.sep).join("/"));
    const known = named?.filter((file) => group.includes(file)) ?? [];
    for (const file of known.length > 0 ? known : group) {
      failed.add(file);
    }
  }
  return { passed: failed.size === 0, failed: [...failed].sort(byText), ...(problem ? { problem } : {}) };
}

/** The report of Jest, and of Vitest, which writes the same format. */
function jestLike(stdout: string): string[] | undefined {
  const { testResults } = asRecord(readJson(stdout));
  return Array.isArray(testResults)
    ? testResults.flatMap((item: unknown) => {
        const { name, status } = asRecord(item);
        return typeof name === "string" && status === "failed" ? [name] : [];
      })
    : undefined;
}

/** Tests can print before and after the report. */
function readJson(stdout: string): unknown {
  const first = stdout.indexOf("{");
  const last = stdout.lastIndexOf("}");
  if (first === -1 || last < first) {
    return undefined;
  }
  try {
    return JSON.parse(stdout.slice(first, last + 1));
  } catch {
    // The output had other braces around the report.
    return undefined;
  }
}

/** The validation check that runs the tests of changed files: `changed-tests`, or `changed-tests@backend` with several packages. */
export const CHANGED_TESTS = "changed-tests";

export function isChangedTestsCheck(id: string): boolean {
  return id === CHANGED_TESTS || id.startsWith(`${CHANGED_TESTS}@`);
}
