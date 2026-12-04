import ts from "typescript";
import type { TextEdit } from "../../models/sourceAnalysis";
import { isAssignmentTarget, unwrap } from "../parser/nodeApiResolver";
import { findProperty, invocationOf } from "./callConditions";
import { fitsWithoutParentheses } from "./expressionTemplate";
import { hasComment, matchQuotes, obstacleIn, type Action, type FixContext, type FixResult } from "./fixSupport";

/** Changes the arguments of a call and, if needed, the name of the function. */
export function changeArguments(node: ts.Expression, action: Action<"arguments">, { sourceFile }: FixContext): FixResult {
  const call = invocationOf(node);
  const obstacle = call ? obstacleIn(call) : "The function is passed on as a value.";
  if (!call || obstacle !== undefined) {
    return { reason: obstacle ?? "" };
  }
  const values = call.arguments ?? [];
  const tooFew = { reason: "The call has too few arguments." };
  const edits: TextEdit[] = [];
  if (action.rename !== undefined) {
    if (!ts.isPropertyAccessExpression(node)) {
      return { reason: "The function is used through its own name here, which other calls may share." };
    }
    edits.push({ start: node.name.getStart(), end: node.name.getEnd(), text: action.rename });
  }
  if (action.wrap) {
    const value = values[action.wrap.argument];
    if (!value) {
      return tooFew;
    }
    const [before = "", after = ""] = action.wrap.template.split("$1");
    const parameter = /^\((\w+)\) =>/.exec(before)?.[1];
    const isFunction = ts.isArrowFunction(value) || ts.isFunctionExpression(value);
    // Inside a new function the value is evaluated later, which only a name or a function survives.
    if (parameter !== undefined && !ts.isIdentifier(value) && !isFunction) {
      return { reason: "The callback is not a function or a plain name." };
    }
    if (parameter !== undefined && mentions(value, parameter)) {
      return { reason: `The callback uses the name ${parameter}.` };
    }
    const bare = parameter === undefined || ts.isIdentifier(value);
    edits.push(
      { start: value.getStart(), end: value.getStart(), text: `${before}${bare ? "" : "("}` },
      { start: value.getEnd(), end: value.getEnd(), text: `${bare ? "" : ")"}${after}` },
    );
  }
  if (action.insert) {
    const text = matchQuotes(action.insert.value, sourceFile);
    const next = values[action.insert.argument];
    const last = values.at(-1);
    if (next) {
      edits.push({ start: next.getStart(), end: next.getStart(), text: `${text}, ` });
    } else if (last && values.length === action.insert.argument) {
      edits.push({ start: last.getEnd(), end: last.getEnd(), text: `, ${text}` });
    } else {
      return tooFew;
    }
  }
  if (action.set) {
    const options = values[action.set.argument];
    const object = options && unwrap(options);
    const property = object && ts.isObjectLiteralExpression(object) ? findProperty(object, action.set.property) : undefined;
    if (!property || !ts.isPropertyAssignment(property)) {
      return { reason: "The options are not written out in the call." };
    }
    const { initializer } = property;
    edits.push({ start: initializer.getStart(), end: initializer.getEnd(), text: matchQuotes(action.set.value, sourceFile) });
  }
  return { edits };
}

/** Removes a call that has no effect any more, if nothing uses its result. */
export function removeCall(node: ts.Expression): FixResult {
  const call = invocationOf(node);
  const statement = call?.parent;
  if (!call || !ts.isPropertyAccessExpression(node) || !statement || !ts.isExpressionStatement(statement)) {
    return { reason: "The call is part of another expression." };
  }
  const { parent } = statement;
  if (!ts.isBlock(parent) && !ts.isSourceFile(parent) && !ts.isCaseOrDefaultClause(parent)) {
    return { reason: "The call is the only content of a statement." };
  }
  if (!(call.arguments ?? []).every(hasNoEffect)) {
    return { reason: "The arguments of the call may have an effect of their own." };
  }
  const { text } = node.getSourceFile();
  const start = statement.getStart();
  const end = statement.getEnd();
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const rest = /^[ \t]*(?:\r?\n|$)/.exec(text.slice(end));
  // A statement that had a line to itself takes the line with it.
  return rest && text.slice(lineStart, start).trim() === ""
    ? { edits: [{ start: lineStart, end: end + rest[0].length, text: "" }] }
    : { edits: [{ start, end, text: "" }] };
}

/** Replaces a value that is only read. */
export function replaceValue(node: ts.Expression, { to }: Action<"value">, context: FixContext): FixResult {
  if (invocationOf(node) || ts.isShorthandPropertyAssignment(node.parent)) {
    return { reason: "The value is not only read here." };
  }
  const obstacle = moduleObstacle(to, node, context);
  return obstacle === undefined
    ? { edits: [{ start: node.getStart(), end: node.getEnd(), text: to }] }
    : { reason: obstacle };
}

/** Replaces `!value` and comparisons with null or undefined. */
export function replaceAbsence(node: ts.Expression, { to }: Action<"absence">, context: FixContext): FixResult {
  const check = absenceCheck(node);
  if (!check) {
    return { reason: "The value is used for more than a check whether it is missing." };
  }
  const obstacle = moduleObstacle(to, node, context);
  if (obstacle !== undefined) {
    return { reason: obstacle };
  }
  const span = { start: check.getStart(), end: check.getEnd() };
  return hasComment(span, check)
    ? { reason: "A comment inside the check would be lost." }
    : { edits: [{ ...span, text: fitsWithoutParentheses("comparison", check) ? to : `(${to})` }] };
}

/** Changes a property of an object of which only the property name is known. */
export function fixProperty(name: ts.MemberName, action: Action<"rename"> | Action<"getter">): FixResult {
  const access = name.parent;
  if (
    !ts.isPropertyAccessExpression(access) ||
    access.expression.kind === ts.SyntaxKind.ThisKeyword ||
    access.expression.kind === ts.SyntaxKind.SuperKeyword
  ) {
    return { reason: "The property may belong to your own class." };
  }
  const edit = { start: name.getStart(), end: name.getEnd() };
  if (action.kind === "rename") {
    return { edits: [{ ...edit, text: action.to }] };
  }
  // The method returns a copy, so writing to the copy would have no effect.
  const { parent } = access;
  const isEntry = ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent);
  return isAssignmentTarget(access) || invocationOf(access) || (isEntry && isAssignmentTarget(parent))
    ? { reason: "The property is changed or called here." }
    : { edits: [{ ...edit, text: `${action.to}()` }] };
}

function absenceCheck({ parent }: ts.Expression): ts.Expression | undefined {
  if (ts.isPrefixUnaryExpression(parent)) {
    return parent.operator === ts.SyntaxKind.ExclamationToken ? parent : undefined;
  }
  if (!ts.isBinaryExpression(parent)) {
    return undefined;
  }
  const operator = parent.operatorToken.kind;
  const isEqual = operator === ts.SyntaxKind.EqualsEqualsToken || operator === ts.SyntaxKind.EqualsEqualsEqualsToken;
  const isMissing = (side: ts.Expression): boolean =>
    side.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(side) && side.text === "undefined");
  return isEqual && (isMissing(parent.left) || isMissing(parent.right)) ? parent : undefined;
}

/** `require` and `module` exist only in CommonJS files. */
function moduleObstacle(text: string, node: ts.Node, context: FixContext): string | undefined {
  const names = ["require", "module"].filter((name) => new RegExp(`\\b${name}\\b`).test(text));
  if (names.length > 0 && (ts.isExternalModule(context.sourceFile) || /\.m[jt]s$/i.test(context.fileName))) {
    return "This file is an ES module, which has no require.";
  }
  const shadowed = names.find((name) => !context.resolver.isGlobalAt(name, node));
  return shadowed === undefined ? undefined : `${shadowed} means something else here.`;
}

function hasNoEffect(value: ts.Expression): boolean {
  return (
    ts.isIdentifier(value) ||
    ts.isLiteralExpression(value) ||
    ts.isArrowFunction(value) ||
    ts.isFunctionExpression(value) ||
    value.kind === ts.SyntaxKind.TrueKeyword ||
    value.kind === ts.SyntaxKind.FalseKeyword
  );
}

function mentions(node: ts.Node, name: string): boolean {
  return (ts.isIdentifier(node) && node.text === name) || (ts.forEachChild(node, (child) => mentions(child, name)) ?? false);
}
