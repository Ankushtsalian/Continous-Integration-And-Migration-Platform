import path from "node:path";
import { parseManifest } from "../configuration/runtime-config/packageJson";
import type {
  ProjectValidation,
  SyntaxChecker,
  ValidationCheck,
  ValidationHooks,
  ValidationRequest,
} from "../core/contracts";
import { owningPackage } from "../core/project-discovery/packageOwnership";
import { parseNodeVersion } from "../core/version-management/nodeVersionParser";
import { WorkspaceAccessError } from "../core/workspace/WorkspaceReader";
import type { ValidationProblem, ValidationReport, ValidationResult, ValidationStatus } from "../models/execution";
import type { LocalRuntime } from "../models/localRuntime";
import type { MigrationStage } from "../models/migrationPlan";
import { asRecord, unique } from "../utils/guards";
import { findInstalled, findNpm } from "./localTools";
import { dependencyProblems, lintProblems, typeProblems } from "./problems";
import { runProcess, type ProcessResult, type ProcessRunner } from "./processRunner";
import { CHANGED_TESTS, findTestRunner, isChangedTestsCheck, MAX_TEST_FILES, relatedTests, runTests } from "./relatedTests";

const MINUTE = 60_000;
const MAX_SYNTAX_FILES = 200;
const PLACEHOLDER_TEST = /no test specified/;
const INTEGRATION_SCRIPTS = ["test:integration", "integration", "test:int", "test:e2e", "e2e"];

interface Outcome {
  readonly status: ValidationStatus;
  readonly detail: string;
  readonly problems?: readonly ValidationProblem[];
}

interface Check extends ValidationCheck {
  /** Set when there is nothing to run. */
  readonly outcome?: Outcome;
  readonly run?: (hooks: ValidationHooks) => Promise<Outcome>;
}

/**
 * Checks a project with what is installed. Project tools run only after the
 * developer selected them. Build and tests count only on the target runtime:
 * a pass on another version would say nothing about the migration.
 */
export class ProjectValidator implements ProjectValidation {
  public constructor(
    private readonly syntax: SyntaxChecker,
    private readonly run: ProcessRunner = runProcess,
    private readonly now: () => Date = () => new Date(),
  ) {}

  public async listChecks(request: ValidationRequest): Promise<ValidationCheck[]> {
    return (await this.createChecks(request)).map(({ id, title, command, startsProjectCode, selectable, recommended }) => ({
      id,
      title,
      startsProjectCode,
      selectable,
      recommended,
      ...(command === undefined ? {} : { command }),
    }));
  }

  public async validate(
    request: ValidationRequest,
    selected: readonly string[],
    hooks: ValidationHooks = {},
  ): Promise<ValidationReport> {
    const checks = await this.createChecks(request);
    const results: ValidationResult[] = [];
    for (const check of checks) {
      hooks.signal?.throwIfAborted();
      const startedAt = performance.now();
      let outcome = check.outcome;
      if (!outcome && check.run) {
        if (check.selectable && !selected.includes(check.id)) {
          outcome = { status: "manual", detail: "You did not select this check." };
        } else {
          hooks.onProgress?.(check.title);
          outcome = await check.run(hooks);
        }
      }
      results.push({
        id: check.id,
        title: check.title,
        ...(outcome ?? { status: "not-available" as const, detail: "This check cannot run." }),
        ...(check.command === undefined ? {} : { command: check.command }),
        ...(check.run ? { durationMs: Math.round(performance.now() - startedAt) } : {}),
      });
    }
    const [runtime] = request.targetRuntimes;
    return {
      target: request.target.text,
      finishedAt: this.now().toISOString(),
      ...(runtime ? { runtime: runtime.version.text } : {}),
      results,
    };
  }

  private async createChecks(request: ValidationRequest): Promise<Check[]> {
    const { metadata, target, targetRuntimes, stage } = request;
    const [targetRuntime] = targetRuntimes;
    const packages = await Promise.all(
      metadata.analyzedPackages.map(async (directory) => ({ directory, checks: await this.packageChecks(request, directory) })),
    );
    if (request.toolsOnly === true) {
      return combine(packages).filter(({ id }) => !isChangedTestsCheck(id));
    }
    if (request.changedTestsOnly === true) {
      return combine(packages).filter(({ id }) => isChangedTestsCheck(id));
    }
    return [
      {
        id: "runtime",
        title: "Target runtime",
        startsProjectCode: false,
        selectable: false,
        recommended: true,
        ...(targetRuntime
          ? { run: (hooks) => this.checkRuntime(targetRuntime, hooks) }
          : { outcome: missingRuntime(target.text) }),
      },
      {
        id: "syntax",
        title: "Syntax of source files",
        startsProjectCode: false,
        selectable: false,
        recommended: true,
        ...(metadata.files.sourceFiles.length > 0
          ? { run: (hooks) => this.checkSyntax(request, hooks) }
          : { outcome: { status: "not-available", detail: "The project has no JavaScript or TypeScript files." } }),
      },
      {
        id: "apis",
        title: "Deprecated and removed APIs",
        startsProjectCode: false,
        selectable: false,
        recommended: true,
        outcome: checkApis(request),
      },
      {
        id: "engines",
        title: "Versions that dependencies support",
        startsProjectCode: false,
        selectable: false,
        recommended: true,
        outcome: checkEngines(stage, target.text),
      },
      ...combine(packages),
      ...manualChecks(stage),
    ];
  }

  /** The checks that use the scripts, tools and lockfile of one package. */
  private async packageChecks(request: ValidationRequest, directory: string): Promise<Check[]> {
    const { files, metadata, target, targetRuntimes } = request;
    const [targetRuntime] = targetRuntimes;
    const anyRuntime = targetRuntime ?? request.otherRuntimes[0];
    const npm = targetRuntime && (await findNpm(targetRuntime.executable));
    const scripts = await this.readScripts(request, directory);
    const cwd = path.join(files.root, directory);
    const onRuntime = (runtime: LocalRuntime): string =>
      `Ran on Node.js ${runtime.version.text}${runtime === targetRuntime ? "" : ", which is not the target version"}.`;

    const script = (id: string, title: string, name: string | undefined, recommended: boolean): Check => {
      const text = name === undefined ? undefined : scripts.get(name);
      const base = { id, title, startsProjectCode: true, recommended };
      if (name === undefined || text === undefined || (name === "test" && PLACEHOLDER_TEST.test(text))) {
        return { ...base, selectable: false, outcome: { status: "not-available", detail: "package.json has no script for this." } };
      }
      if (!targetRuntime || !npm) {
        return {
          ...base,
          selectable: false,
          outcome: targetRuntime
            ? { status: "not-available", detail: `npm was not found next to Node.js ${targetRuntime.version.text}.` }
            : missingRuntime(target.text),
        };
      }
      return {
        ...base,
        selectable: true,
        command: `npm run ${name}`,
        run: async (hooks) =>
          describeExit(
            await this.run({
              executable: targetRuntime.executable,
              args: [npm, "run", name],
              cwd,
              timeoutMs: 15 * MINUTE,
              signal: hooks.signal,
              onOutput: hooks.onOutput,
            }),
            `Ran on Node.js ${targetRuntime.version.text}.`,
          ),
      };
    };

    /** A tool that reads code but does not prove anything about the runtime. */
    const tool = async (
      id: string,
      title: string,
      configured: string | undefined,
      segments: readonly string[],
      args: readonly string[],
      judge: (result: ProcessResult, where: string) => Outcome,
      command: string,
    ): Promise<Check> => {
      const base = { id, title, startsProjectCode: true, recommended: true };
      const unavailable = (detail: string): Check => ({
        ...base,
        selectable: false,
        outcome: { status: "not-available", detail },
      });
      if (configured !== undefined) {
        return unavailable(configured);
      }
      const file = await findInstalled(files.root, directory, ...segments);
      if (file === undefined) {
        return unavailable("It is not installed in this project. Install the project's dependencies first.");
      }
      if (!anyRuntime) {
        return unavailable("No Node.js runtime was found on this machine.");
      }
      return {
        ...base,
        selectable: true,
        command,
        run: async (hooks) =>
          judge(
            await this.run({
              executable: anyRuntime.executable,
              args: [file, ...args],
              cwd,
              timeoutMs: 10 * MINUTE,
              signal: hooks.signal,
              // ESLint's machine-readable output quotes source code and helps nobody.
              onOutput: id === "lint" ? undefined : hooks.onOutput,
            }),
            onRuntime(anyRuntime),
          ),
      };
    };

    const hasTool = (name: string): boolean => metadata.tools.some(
        (item) =>
          item.name === name &&
          item.evidence.some((file) => owningPackage(file, metadata.packageDirectories) === directory),
      );
    const tsconfig = [directory, "tsconfig.json"].filter(Boolean).join("/");
    const integration = INTEGRATION_SCRIPTS.find((name) => scripts.has(name));
    return [
      await this.dependencyTree(request, directory, anyRuntime),
      await tool(
        "types",
        "Type check",
        metadata.files.configurationFiles.includes(tsconfig) ? undefined : "The project has no tsconfig.json.",
        ["typescript", "bin", "tsc"],
        ["--noEmit", "--pretty", "false", "-p", "tsconfig.json"],
        (result, where) => withProblems(describeExit(result, where), typeProblems(result.stdout, directory)),
        "tsc --noEmit",
      ),
      await tool(
        "lint",
        "Lint",
        hasTool("ESLint") ? undefined : "The project does not use ESLint.",
        ["eslint", "bin", "eslint.js"],
        [".", "--format", "json"],
        (result, where) => describeLint(result, where, files.root, directory),
        "eslint .",
      ),
      script("build", "Build", "build", true),
      await this.changedTests(request, directory, scripts.get("test")),
      script("test", "Tests", "test", true),
      script("integration", "Integration tests", integration, false),
    ];
  }

  /**
   * Runs only the test files that load a file that CIMP or Claude changed, so that a failure
   * points at the change. Like the test script, it counts only on the target runtime.
   */
  private async changedTests(request: ValidationRequest, directory: string, testScript: string | undefined): Promise<Check> {
    const { files, metadata, changedFiles, sourceCode, target, targetRuntimes } = request;
    const [runtime] = targetRuntimes;
    // Not picked in a full validation, which runs all tests anyway.
    const base = { id: CHANGED_TESTS, title: "Tests of changed files", startsProjectCode: true, recommended: false };
    const unavailable = (outcome: Outcome): Check => ({ ...base, selectable: false, outcome });
    const own = (file: string): boolean => owningPackage(file, metadata.analyzedPackages) === directory;
    const changed = changedFiles.filter(own);
    if (changed.length === 0) {
      return unavailable({ status: "not-available", detail: "Neither Auto-fix nor Claude has changed a source file of this package." });
    }
    const tests = relatedTests(changed, sourceCode.links).filter(own);
    if (tests.length === 0) {
      return unavailable({
        status: "not-available",
        detail: `No test file loads the ${changed.length} changed files, directly or through others. Test them by hand.`,
      });
    }
    if (!runtime) {
      return unavailable(missingRuntime(target.text));
    }
    const runner = await findTestRunner(files.root, directory, testScript);
    if (!runner) {
      return unavailable({
        status: "not-available",
        detail: "CIMP can run single test files with Jest, Vitest, Mocha or the Node.js test runner, and found none of them installed. Run the Tests check.",
      });
    }
    const selected = tests.slice(0, MAX_TEST_FILES);
    const left = tests.length - selected.length;
    return {
      ...base,
      selectable: true,
      command: runner.command,
      run: async (hooks) => {
        const result = await runTests({
          root: files.root,
          directory,
          files: selected,
          runner,
          executable: runtime.executable,
          run: this.run,
          signal: hooks.signal,
          onOutput: hooks.onOutput,
        });
        const where = `${runner.name} on Node.js ${runtime.version.text}.${left > 0 ? ` ${left} more test files were not run.` : ""}`;
        if (result.problem === "timeout") {
          return { status: "failed", detail: `It did not finish in time and was stopped. ${where}`, problems: testProblems(result.failed) };
        }
        if (result.passed) {
          return {
            status: left > 0 ? "warning" : "passed",
            detail: `${selected.length} test files that load the ${changed.length} changed files passed. ${where}`,
          };
        }
        return {
          status: "failed",
          detail: `${result.failed.length} of ${selected.length} test files failed. ${where} The CIMP Validation output has the details.`,
          problems: testProblems(result.failed),
        };
      },
    };
  }

  private async readScripts({ files, metadata }: ValidationRequest, directory: string): Promise<Map<string, string>> {
    if (!metadata.packageManifest.found) {
      return new Map();
    }
    const manifest = parseManifest(await files.readText(path.posix.join(directory, "package.json")));
    return new Map(
      Object.entries(asRecord(manifest.scripts)).flatMap(([name, text]): [string, string][] =>
        typeof text === "string" ? [[name, text]] : [],
      ),
    );
  }

  private async checkRuntime(runtime: LocalRuntime, hooks: ValidationHooks): Promise<Outcome> {
    const { exitCode, stdout } = await this.run({
      executable: runtime.executable,
      args: ["--version"],
      cwd: path.dirname(runtime.executable),
      timeoutMs: MINUTE / 6,
      signal: hooks.signal,
    });
    const actual = parseNodeVersion(stdout.trim())?.text;
    return exitCode === 0 && actual === runtime.version.text
      ? { status: "passed", detail: `Node.js ${actual} starts (${runtime.origin}).` }
      : {
          status: "failed",
          detail: `The installation for Node.js ${runtime.version.text} ${actual ? `is version ${actual}` : "does not start"}.`,
        };
  }

  private async checkSyntax(request: ValidationRequest, hooks: ValidationHooks): Promise<Outcome> {
    const { files, metadata, changedFiles, targetRuntimes } = request;
    const [runtime] = targetRuntimes;
    const invalid: string[] = [];
    const unreadable: string[] = [];
    const rejected: string[] = [];
    // Changed files come first, so that the limit below never leaves them out.
    const sources = unique([...changedFiles, ...metadata.files.sourceFiles]);
    for (const file of sources) {
      hooks.signal?.throwIfAborted();
      let text: string;
      try {
        text = await files.readText(file);
      } catch (error) {
        if (!(error instanceof WorkspaceAccessError)) {
          throw error;
        }
        unreadable.push(file);
        continue;
      }
      const error = await this.syntax.findError(file, text);
      if (error) {
        invalid.push(`${file}:${error.line}`);
      }
      await new Promise((resolve) => setImmediate(resolve));
    }
    // `node --check` reads JavaScript only, and does not run it.
    const scripts = sources
      .filter((file) => /\.[cm]?js$/i.test(file) && !unreadable.includes(file))
      .slice(0, MAX_SYNTAX_FILES);
    if (runtime) {
      for (const file of scripts) {
        const { exitCode } = await this.run({
          executable: runtime.executable,
          args: ["--check", path.join(files.root, file)],
          cwd: files.root,
          timeoutMs: MINUTE,
          signal: hooks.signal,
          onOutput: hooks.onOutput,
        });
        if (exitCode !== 0 && !invalid.some((item) => item.startsWith(`${file}:`))) {
          (changedFiles.includes(file) ? invalid : rejected).push(file);
        }
      }
    }
    if (invalid.length > 0) {
      return { status: "failed", detail: `Not valid: ${list(invalid)}.` };
    }
    const parsed = `${sources.length - unreadable.length} files parsed${runtime && scripts.length > 0 ? `, ${scripts.length} of them also by Node.js ${runtime.version.text}` : ""}.`;
    if (rejected.length > 0 || unreadable.length > 0) {
      return {
        status: "warning",
        detail: [
          parsed,
          rejected.length > 0
            ? `Node.js cannot run these files as they are, which is normal for files with JSX that a build tool converts: ${list(rejected)}.`
            : "",
          unreadable.length > 0 ? `Could not be read: ${list(unreadable)}.` : "",
        ]
          .filter(Boolean)
          .join(" "),
      };
    }
    return { status: "passed", detail: parsed };
  }

  private async dependencyTree(
    request: ValidationRequest,
    directory: string,
    runtime: LocalRuntime | undefined,
  ): Promise<Check> {
    const { files, metadata } = request;
    const base = { id: "dependencies", title: "Installed dependencies", startsProjectCode: false, recommended: true };
    const unavailable = (detail: string): Check => ({
      ...base,
      selectable: false,
      outcome: { status: "not-available", detail },
    });
    const lockfile = [directory, "package-lock.json"].filter(Boolean).join("/");
    if (!metadata.files.lockfiles.includes(lockfile)) {
      return unavailable("CIMP can check this only for projects with a package-lock.json.");
    }
    const npm = runtime && (await findNpm(runtime.executable));
    if (!runtime || !npm) {
      return unavailable("npm was not found next to a Node.js runtime on this machine.");
    }
    return {
      ...base,
      selectable: true,
      command: "npm ls --all",
      run: async (hooks) => {
        const { exitCode, problem, stdout } = await this.run({
          executable: runtime.executable,
          args: [npm, "ls", "--all", "--json"],
          cwd: path.join(files.root, directory),
          timeoutMs: 2 * MINUTE,
          signal: hooks.signal,
        });
        if (problem) {
          return describeExit({ problem, stdout }, "");
        }
        const list = readProblems(stdout);
        const problems = list?.length;
        if (exitCode === 0 && problems === 0) {
          return { status: "passed", detail: "The installed packages match package.json and the lockfile." };
        }
        return withProblems(
          {
            status: "failed",
            detail: `npm reports ${problems ?? "an unknown number of"} problems, such as missing or wrong versions. Run npm ls to see them.`,
          },
          dependencyProblems(list ?? []),
        );
      },
    };
  }
}

/** A long list would hide the rest of the result. */
function list(files: readonly string[]): string {
  return files.slice(0, 20).join(", ") + (files.length > 20 ? ` and ${files.length - 20} more` : "");
}

function missingRuntime(target: string): Outcome {
  return {
    status: "not-available",
    detail: `Node.js ${target} is not installed on this machine, so this was not checked. CIMP never downloads runtimes.`,
  };
}

/** With several packages, each check names its package. One that no package can run is listed once. */
function combine(packages: readonly { readonly directory: string; readonly checks: readonly Check[] }[]): Check[] {
  const [first] = packages;
  if (!first || packages.length === 1) {
    return [...(first?.checks ?? [])];
  }
  return first.checks.flatMap((check, index) => {
    const usable = packages.flatMap(({ directory, checks }) => {
      const item = checks[index];
      return item?.selectable === true
        ? [{ ...item, id: `${item.id}@${directory}`, title: `${item.title} (${directory || "workspace root"})` }]
        : [];
    });
    return usable.length > 0 ? usable : [check];
  });
}

function describeExit({ exitCode, problem }: ProcessResult, where: string): Outcome {
  if (problem === "timeout") {
    return { status: "failed", detail: `It did not finish in time and was stopped. ${where}`.trim() };
  }
  if (exitCode === undefined) {
    return { status: "failed", detail: `It could not be started or ended unexpectedly. ${where}`.trim() };
  }
  return exitCode === 0
    ? { status: "passed", detail: where }
    : { status: "failed", detail: `Exit code ${exitCode}. ${where} The CIMP Validation output has the details.` };
}

function testProblems(files: readonly string[]): ValidationProblem[] {
  return files.map((file) => ({ code: "test failed", file }));
}

function withProblems(outcome: Outcome, problems: readonly ValidationProblem[]): Outcome {
  return outcome.status === "passed" || problems.length === 0 ? outcome : { ...outcome, problems };
}

function describeLint(result: ProcessResult, where: string, root: string, projectRoot: string): Outcome {
  let report: unknown;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    // ESLint prints no report when its configuration is broken.
    report = undefined;
  }
  if (!Array.isArray(report) || result.exitCode === undefined || result.exitCode > 1) {
    return result.problem
      ? describeExit(result, where)
      : { status: "failed", detail: `ESLint could not check the project (exit code ${result.exitCode ?? "none"}). ${where}` };
  }
  const sum = (key: string): number =>
    report.reduce((total: number, file: unknown) => total + (Number(asRecord(file)[key]) || 0), 0);
  const errors = sum("errorCount");
  const warnings = sum("warningCount");
  return withProblems(
    {
      status: errors > 0 ? "failed" : warnings > 0 ? "warning" : "passed",
      detail: `${errors} errors and ${warnings} warnings in ${report.length} files. ${where}${errors + warnings > 0 ? " Run ESLint to see the messages." : ""}`,
    },
    lintProblems(report, root, projectRoot),
  );
}

function readProblems(stdout: string): readonly unknown[] | undefined {
  try {
    const { problems } = asRecord(JSON.parse(stdout));
    return Array.isArray(problems) ? problems : [];
  } catch {
    // npm failed before it could print a report.
    return undefined;
  }
}

/** The analysis was refreshed after the last change, so its findings describe the current code. */
function checkApis({ stage, sourceCode, metadata }: ValidationRequest): Outcome {
  if (!stage) {
    return { status: "not-available", detail: "There is no plan to compare the code with. Set the source version." };
  }
  if (!stage.findings.some((finding) => finding.area === "runtime")) {
    return { status: "not-available", detail: "The plan does not cover the runtime." };
  }
  const findings = stage.findings.filter((finding) => finding.usages && finding.usages.length > 0);
  const places = (selected: typeof findings): number =>
    new Set(selected.flatMap((finding) => finding.usages ?? []).map((use) => `${use.file}:${use.line}:${use.column}`)).size;
  const breaking = findings.filter((finding) => finding.status === "affected" && finding.rule.severity === "breaking");
  const incomplete = sourceCode.skippedFiles.length > 0 || metadata.truncated;
  if (breaking.length > 0) {
    return { status: "failed", detail: `${places(breaking)} places still use APIs that break in this version.` };
  }
  if (findings.length > 0) {
    return { status: "warning", detail: `${places(findings)} places use deprecated APIs, or may use changed ones.` };
  }
  return incomplete
    ? { status: "warning", detail: "No use found, but some source files were not analyzed." }
    : { status: "passed", detail: "No direct use found of the APIs that CIMP can recognize." };
}

function checkEngines(stage: MigrationStage | undefined, target: string): Outcome {
  const dependencies = stage?.dependencies;
  if (!dependencies || Object.values(dependencies.counts).every((count) => count === 0)) {
    return { status: "not-available", detail: "The plan has no information about installed packages." };
  }
  const { excluded, counts, complete } = dependencies;
  if (excluded.length > 0) {
    return { status: "warning", detail: `${excluded.length} packages state that they do not support Node.js ${target}.` };
  }
  return counts.unknown > 0 || !complete
    ? { status: "warning", detail: `No package excludes Node.js ${target}, but ${counts.unknown} do not say which versions they support.` }
    : { status: "passed", detail: `Every package states that it supports Node.js ${target}. That is not a test.` };
}

function manualChecks(stage: MigrationStage | undefined): Check[] {
  return (stage?.validation ?? [])
    .filter((item) => item.availability === "manual")
    .map((item, index) => ({
      id: `manual-${index}`,
      title: item.title,
      startsProjectCode: false,
      selectable: false,
      recommended: false,
      outcome: { status: "manual", detail: item.detail },
    }));
}
