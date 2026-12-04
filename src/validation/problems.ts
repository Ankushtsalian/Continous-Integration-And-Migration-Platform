import path from "node:path";
import { PROBLEM_LIMIT } from "../core/confidence/compareWithBaseline";
import type { ValidationProblem } from "../models/execution";
import { asRecord } from "../utils/guards";

const MAX_PROBLEMS = PROBLEM_LIMIT;
const TYPE_ERROR = /^(.+?)\((\d+),\d+\): error (TS\d+):/gm;
const NPM_PROBLEM = /^(missing|invalid|extraneous|peer dep missing):\s*((?:@[^\s/@,]+\/)?[^\s/@,]+)@([^\s,]+)/;
/** Anything else can be an address, which can contain a password. */
const PLAIN_VERSION = /^[\w.^~<>=*+-]+$/;

/**
 * Places and codes from the output of tools. Messages are left out, because they
 * can quote source code. The output view shows them.
 */
export function typeProblems(stdout: string, projectRoot: string): ValidationProblem[] {
  return [...stdout.matchAll(TYPE_ERROR)]
    .slice(0, MAX_PROBLEMS)
    .flatMap(([, file = "", line, code = ""]) => {
      const place = toWorkspacePath(file, "", projectRoot);
      return place === undefined ? [] : [{ code, file: place, line: Number(line) }];
    });
}

export function lintProblems(report: readonly unknown[], root: string, projectRoot: string): ValidationProblem[] {
  const problems: ValidationProblem[] = [];
  for (const item of report) {
    const { filePath, messages } = asRecord(item);
    const file = typeof filePath === "string" ? toWorkspacePath(filePath, root, projectRoot) : undefined;
    for (const message of file !== undefined && Array.isArray(messages) ? messages : []) {
      const { ruleId, line } = asRecord(message);
      problems.push({
        code: typeof ruleId === "string" ? ruleId : "syntax or configuration",
        ...(file === undefined ? {} : { file }),
        ...(typeof line === "number" ? { line } : {}),
      });
      if (problems.length === MAX_PROBLEMS) {
        return problems;
      }
    }
  }
  return problems;
}

export function dependencyProblems(problems: readonly unknown[]): ValidationProblem[] {
  return problems.slice(0, MAX_PROBLEMS).flatMap((problem) => {
    const match = typeof problem === "string" ? NPM_PROBLEM.exec(problem) : null;
    if (!match) {
      return [];
    }
    const [, kind = "", name = "", version = ""] = match;
    return [{ code: `${name}${PLAIN_VERSION.test(version) ? `@${version}` : ""} (${kind})` }];
  });
}

/** Undefined for files outside the workspace. */
function toWorkspacePath(file: string, root: string, projectRoot: string): string | undefined {
  const relative =
    root !== "" && path.isAbsolute(file)
      ? path.relative(root, file).split(path.sep).join("/")
      : path.posix.join(projectRoot, file.replaceAll("\\", "/"));
  return relative.startsWith("../") || path.isAbsolute(relative) ? undefined : relative;
}
