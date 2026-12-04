import { builtinModules } from "node:module";
import path from "node:path";
import ts from "typescript";
import type { TextEdit } from "../../models/sourceAnalysis";
import { parseSource } from "../parser/sourceParser";
import { invocationOf } from "./callConditions";
import { hasComment, obstacleIn, type Action, type FixContext, type FixResult } from "./fixSupport";

export interface Helper {
  readonly name: string;
  /** The `require("crypto")` calls in the code, in order. */
  readonly requires: readonly { readonly start: number; readonly end: number; readonly module: string }[];
}

/** A replacement for an API has no reason to start processes or to run text as code. */
const REFUSED_MODULES = new Set(["child_process", "cluster", "inspector", "module", "repl", "vm", "worker_threads"]);
const REFUSED_NAMES = new Set(["eval", "Function", "module", "exports"]);

/** Checks the code of a helper function. Returns the reason if it cannot be used. */
export function parseHelper(code: string): Helper | string {
  const { sourceFile, syntaxError } = parseSource("helper.js", code);
  const [statement] = sourceFile.statements;
  if (syntaxError || sourceFile.statements.length !== 1 || !statement || !ts.isFunctionDeclaration(statement) || !statement.name) {
    return "The helper must be exactly one function declaration with a name.";
  }
  if (statement.modifiers?.some(({ kind }) => kind !== ts.SyntaxKind.AsyncKeyword)) {
    return "The helper must not be exported.";
  }
  if (statement.getStart() !== 0 || statement.getEnd() !== code.length) {
    return "The helper must not have text before or after the function.";
  }
  const requires: { start: number; end: number; module: string }[] = [];
  let problem: string | undefined;
  const visit = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.ImportKeyword) {
      problem ??= "The helper must use require, and not import.";
    }
    if (ts.isIdentifier(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) {
      if (REFUSED_NAMES.has(node.text)) {
        problem ??= `The helper must not use ${node.text}.`;
      }
      if (node.text === "require") {
        const call = node.parent;
        const [argument] = ts.isCallExpression(call) && call.expression === node ? call.arguments : [];
        const name = argument && ts.isStringLiteralLike(argument) ? argument.text.replace(/^node:/, "") : "";
        if (!builtinModules.includes(name) || REFUSED_MODULES.has(name)) {
          problem ??= "The helper can only require modules of Node.js, and none that start processes or run text as code.";
        } else {
          requires.push({ start: call.getStart(), end: call.getEnd(), module: name });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(statement);
  return problem ?? { name: statement.name.text, requires };
}

/**
 * Uses a function of the same file instead of the API, and adds that function. Several
 * changes can need it, so it is an addition, which is made once.
 */
export function useHelper(node: ts.Expression, { code }: Action<"helper">, context: FixContext): FixResult {
  const helper = parseHelper(code);
  if (typeof helper === "string") {
    throw new Error(helper);
  }
  const { sourceFile, resolver, fileName } = context;
  if (/\.[cm]?tsx?$/i.test(path.extname(fileName))) {
    return { reason: "The helper function has no types." };
  }
  const additions = additionsFor(code, helper, context);
  if (typeof additions === "string") {
    return { reason: additions };
  }
  if (!ts.isExternalModule(sourceFile) && helper.requires.length > 0 && !resolver.isGlobalAt("require", node)) {
    return { reason: "require means something else here." };
  }
  const invocation = invocationOf(node);
  if (!invocation) {
    return ts.isShorthandPropertyAssignment(node.parent)
      ? { reason: "The name is also an object property here." }
      : { edits: [{ start: node.getStart(), end: node.getEnd(), text: helper.name }], additions };
  }
  const obstacle = obstacleIn(invocation);
  if (obstacle !== undefined) {
    return { reason: obstacle };
  }
  const span = { start: invocation.getStart(), end: invocation.expression.getEnd() };
  if (hasComment(span, invocation)) {
    return { reason: "A comment inside the call would be lost." };
  }
  // `new Name` without parentheses would become a plain name.
  const call = ts.isNewExpression(invocation) && !invocation.arguments ? `${helper.name}()` : helper.name;
  return { edits: [{ ...span, text: call }], additions };
}

/** What the file does not have yet, or why the helper cannot be added. */
function additionsFor(code: string, helper: Helper, { sourceFile }: FixContext): TextEdit[] | string {
  const { text } = sourceFile;
  const isModule = ts.isExternalModule(sourceFile);
  const newLine = text.includes("\r\n") ? "\r\n" : "\n";
  const modules = isModule ? [...new Set(helper.requires.map(({ module }) => module))] : [];
  const nameOf = (module: string): string => `node_${module.replace(/\W/g, "_")}`;
  let result = code;
  if (isModule) {
    for (const { start, end, module } of [...helper.requires].reverse()) {
      result = result.slice(0, start) + nameOf(module) + result.slice(end);
    }
  }
  const names = namesIn(sourceFile);
  const additions: TextEdit[] = [];

  const first = sourceFile.statements.find((statement) => !ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression));
  for (const module of modules) {
    const line = `import ${nameOf(module)} from '${module}';`;
    if (sourceFile.statements.some((statement) => ts.isImportDeclaration(statement) && statement.getText() === line)) {
      continue;
    }
    if (names.has(nameOf(module))) {
      return `${nameOf(module)} means something else in this file.`;
    }
    const start = first?.getStart() ?? 0;
    additions.push({ start, end: start, text: `${line}${newLine}` });
  }

  const normalize = (value: string): string => value.replaceAll("\r\n", "\n");
  const exists = sourceFile.statements.some(
    (statement) => ts.isFunctionDeclaration(statement) && normalize(statement.getText()) === normalize(result),
  );
  if (!exists) {
    if (names.has(helper.name)) {
      return `${helper.name} means something else in this file.`;
    }
    // Function declarations can be used before they appear.
    const gap = text === "" || text.endsWith("\n") ? newLine : newLine + newLine;
    additions.push({ start: text.length, end: text.length, text: `${gap}${normalize(result).replaceAll("\n", newLine)}${newLine}` });
  }
  return additions;
}

function namesIn(sourceFile: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      names.add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return names;
}
