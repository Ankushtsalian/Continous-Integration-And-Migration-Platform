import { builtinModules } from "node:module";
import ts from "typescript";
import type { ArgumentKind, CallCondition } from "../../models/sourceRule";
import { outermost, unwrap, type NodeApiResolver } from "../parser/nodeApiResolver";

export type Invocation = ts.CallExpression | ts.NewExpression;

/** The call whose callee is this expression. */
export function invocationOf(node: ts.Node): Invocation | undefined {
  const callee = outermost(node);
  const { parent } = callee;
  return (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression === callee
    ? parent
    : undefined;
}

export function meetsCondition(
  invocation: Invocation,
  condition: CallCondition,
  resolver: NodeApiResolver,
): boolean {
  const parameters = invocation.arguments ?? [];
  if (parameters.some(ts.isSpreadElement)) {
    return false; // The positions are unknown.
  }
  if (
    parameters.length < (condition.minArguments ?? 0) ||
    parameters.length > (condition.maxArguments ?? Number.POSITIVE_INFINITY)
  ) {
    return false;
  }
  if (condition.argument === undefined) {
    return true;
  }
  const argument = parameters[condition.argument];
  return argument !== undefined && meetsValueCondition(argument, condition, resolver);
}

/** The conditions on one value: an argument, or the value of an assignment. */
export function meetsValueCondition(argument: ts.Expression, condition: CallCondition, resolver: NodeApiResolver): boolean {
  const value = unwrap(argument);
  if (condition.kinds && !condition.kinds.includes(kindOf(value, resolver))) {
    return false;
  }
  if (condition.values && !(ts.isStringLiteralLike(value) && condition.values.includes(value.text))) {
    return false;
  }
  if (condition.notNodeCallback && takesNodeCallback(value, resolver)) {
    return false;
  }
  return condition.property === undefined || hasProperty(value, condition.property, condition);
}

/** Functions of built-in modules take a callback, except those in a group that returns promises. */
function takesNodeCallback(value: ts.Expression, resolver: NodeApiResolver): boolean {
  const api = resolver.resolve(value);
  return (
    api?.path.length === 1 &&
    builtinModules.includes(api.module) &&
    !api.module.endsWith("/promises") &&
    !(api.module === "events" && api.path[0] === "once")
  );
}

function hasProperty(value: ts.Expression, name: string, condition: CallCondition): boolean {
  const property = ts.isObjectLiteralExpression(value) ? findProperty(value, name) : undefined;
  if (!property) {
    return false;
  }
  const literal = ts.isPropertyAssignment(property) ? literalValue(unwrap(property.initializer)) : undefined;
  const { propertyValues, propertyExcept } = condition;
  return (
    (!propertyValues || (literal !== undefined && propertyValues.includes(literal))) &&
    (!propertyExcept || literal === undefined || !propertyExcept.includes(literal))
  );
}

export function findProperty(
  object: ts.ObjectLiteralExpression,
  name: string,
): ts.ObjectLiteralElementLike | undefined {
  return object.properties.find(
    ({ name: key }) => key && (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) && key.text === name,
  );
}

function literalValue(node: ts.Expression): string | boolean | undefined {
  if (ts.isStringLiteralLike(node)) {
    return node.text;
  }
  return node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword
    ? node.kind === ts.SyntaxKind.TrueKeyword
    : undefined;
}

/** Judges by syntax only. Anything that depends on run time is unknown. */
export function kindOf(expression: ts.Expression, resolver: NodeApiResolver, depth = 0): ArgumentKind {
  const node = unwrap(expression);
  if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
    return "string";
  }
  if (ts.isNumericLiteral(node)) {
    return "number";
  }
  if (ts.isArrayLiteralExpression(node)) {
    return "array";
  }
  if (ts.isObjectLiteralExpression(node)) {
    return "object";
  }
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    return "function";
  }
  if (depth > 10) {
    return "unknown";
  }
  if (ts.isPrefixUnaryExpression(node) && [ts.SyntaxKind.MinusToken, ts.SyntaxKind.PlusToken].includes(node.operator)) {
    return kindOf(node.operand, resolver, depth + 1) === "number" ? "number" : "unknown";
  }
  if (ts.isConditionalExpression(node)) {
    const kind = kindOf(node.whenTrue, resolver, depth + 1);
    return kind === kindOf(node.whenFalse, resolver, depth + 1) ? kind : "unknown";
  }
  if (ts.isBinaryExpression(node)) {
    const left = kindOf(node.left, resolver, depth + 1);
    const right = kindOf(node.right, resolver, depth + 1);
    const operator = node.operatorToken.kind;
    if (operator === ts.SyntaxKind.PlusToken) {
      return left === "string" || right === "string" ? "string" : left === "number" && right === "number" ? "number" : "unknown";
    }
    const arithmetic = [ts.SyntaxKind.MinusToken, ts.SyntaxKind.AsteriskToken, ts.SyntaxKind.SlashToken];
    return arithmetic.includes(operator) && left === "number" && right === "number" ? "number" : "unknown";
  }
  if (ts.isIdentifier(node)) {
    const initializer = resolver.initializerOf(node);
    return initializer ? kindOf(initializer, resolver, depth + 1) : "unknown";
  }
  return "unknown";
}
