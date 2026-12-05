import path from "node:path";
import { findInstalled } from "./localTools";
import { runProcess, type ProcessRunner } from "./processRunner";

const MINUTE = 60_000;

/** An ESLint error, without its message, which can quote source code. */
export interface LintError {
  /** Relative to the workspace, with forward slashes. */
  readonly file: string;
  readonly line: number;
  /** The ESLint rule, or what else went wrong. */
  readonly rule: string;
}

/**
 * Runs `eslint .` in each package that has ESLint installed, as validation does, and returns
 * the errors. A package whose configuration ESLint cannot read is left out: that is a problem of
 * the setup, which validation reports, not of the code.
 */
export async function lintPackages(
  root: string,
  /** Package folders relative to the root, "" for the root. */
  packages: readonly string[],
  executable = process.execPath,
  run: ProcessRunner = runProcess,
): Promise<LintError[]> {
  const errors = new Map<string, LintError>();
  for (const directory of packages) {
    const eslint = await findInstalled(root, directory, "eslint", "bin", "eslint.js");
    if (eslint === undefined) {
      continue;
    }
    const result = await run({
      executable,
      args: [eslint, ".", "--format", "json"],
      cwd: path.join(root, directory),
      timeoutMs: 5 * MINUTE,
    });
    // A package inside another one is linted twice.
    for (const error of readErrors(result.stdout, result.exitCode, root)) {
      errors.set(`${error.file}:${error.line}:${error.rule}`, error);
    }
  }
  return [...errors.values()];
}

/** Errors of an ESLint JSON report. Exit code 2 means ESLint could not check. */
export function readErrors(stdout: string, exitCode: number | undefined, root: string): LintError[] {
  if (exitCode !== 1) {
    return [];
  }
  let report: unknown;
  try {
    report = JSON.parse(stdout);
  } catch {
    return [];
  }
  if (!Array.isArray(report)) {
    return [];
  }
  return report.flatMap((item: unknown) => {
    const { filePath, messages } = (item ?? {}) as { filePath?: unknown; messages?: unknown };
    if (typeof filePath !== "string" || !Array.isArray(messages)) {
      return [];
    }
    const file = path.relative(root, filePath).split(path.sep).join("/");
    if (file.startsWith("../") || path.isAbsolute(file)) {
      return [];
    }
    return messages.flatMap((message: unknown) => {
      const { ruleId, line, severity } = (message ?? {}) as { ruleId?: unknown; line?: unknown; severity?: unknown };
      return severity === 2
        ? [{ file, line: typeof line === "number" ? line : 0, rule: typeof ruleId === "string" ? ruleId : "syntax or configuration" }]
        : [];
    });
  });
}

/**
 * Lets ESLint fix what it can in these files, with the project's own configuration and only
 * the fixes that its rules mark as safe. Suggestions are never applied, only fixes.
 */
export async function fixFiles(
  root: string,
  /** Package folders relative to the root, "" for the root. */
  packages: readonly string[],
  /** Relative to the root, with forward slashes. */
  files: readonly string[],
  executable = process.execPath,
  run: ProcessRunner = runProcess,
): Promise<void> {
  // Each file belongs to the deepest package that contains it.
  const sorted = [...packages].sort((left, right) => right.length - left.length);
  const byPackage = new Map<string, string[]>();
  for (const file of files) {
    const owner = sorted.find((directory) => directory === "" || file.startsWith(`${directory}/`));
    if (owner !== undefined) {
      byPackage.set(owner, [...(byPackage.get(owner) ?? []), file]);
    }
  }
  for (const [directory, owned] of byPackage) {
    const eslint = await findInstalled(root, directory, "eslint", "bin", "eslint.js");
    if (eslint === undefined) {
      continue;
    }
    const cwd = path.join(root, directory);
    // Errors that remain are found by the lint that follows.
    await run({
      executable,
      args: [
        eslint,
        "--fix",
        "--fix-type",
        "problem,suggestion,layout",
        "--no-error-on-unmatched-pattern",
        "--format",
        "json",
        ...owned.map((file) => path.relative(cwd, path.join(root, file))),
      ],
      cwd,
      timeoutMs: 5 * MINUTE,
    });
  }
}
