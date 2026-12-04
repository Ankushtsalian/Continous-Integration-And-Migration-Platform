import ts from "typescript";
import type { TextEdit } from "../../models/sourceAnalysis";
import { isAssignmentTarget, outermost, unwrap, type NodeApiResolver } from "../parser/nodeApiResolver";
import { invocationOf } from "./callConditions";
import { hasComment, obstacleIn, type FixContext, type FixResult } from "./fixSupport";

/** Properties with an equivalent on the result of `new URL()`, which is `$0`. */
const PATH_PROPERTIES: Readonly<Record<string, string>> = {
  hash: "$0.hash",
  path: "($0.pathname + $0.search)",
  pathname: "$0.pathname",
  query: "$0.search.slice(1)",
  search: "$0.search",
};
const ADDRESS_PROPERTIES: Readonly<Record<string, string>> = {
  ...PATH_PROPERTIES,
  host: "$0.host",
  hostname: "$0.hostname",
  href: "$0.href",
  port: "$0.port",
  protocol: "$0.protocol",
};
const QUERY_OBJECT = "Object.fromEntries($0.searchParams)";

/** Replaces `url.parse()` by `new URL()` if every use of the result is visible and has an equivalent. */
export function replaceUrlParse(node: ts.Expression, { resolver }: FixContext): FixResult {
  const call = invocationOf(node);
  if (!call || !ts.isCallExpression(call)) {
    return { reason: "The function is passed on as a value." };
  }
  const obstacle = obstacleIn(call);
  const [address, parseQuery] = call.arguments;
  if (obstacle !== undefined || !address) {
    return { reason: obstacle ?? "The call has no address." };
  }
  const queryIsObject = parseQuery?.kind === ts.SyntaxKind.TrueKeyword;
  if (call.arguments.length > 2 || (parseQuery && !queryIsObject && parseQuery.kind !== ts.SyntaxKind.FalseKeyword)) {
    return { reason: "The options of the call are not written out." };
  }
  const shadowed = ["URL", ...(queryIsObject ? ["Object"] : [])].find((name) => !resolver.isGlobalAt(name, node));
  if (shadowed !== undefined) {
    return { reason: `${shadowed} means something else here.` };
  }
  const uses = usesOfResult(call, resolver);
  if (!uses) {
    return { reason: "The result is passed on, so it is not visible which of its properties are used." };
  }

  const isRequest = isRequestUrl(address);
  const known = isRequest ? PATH_PROPERTIES : ADDRESS_PROPERTIES;
  const edits: TextEdit[] = [{ start: call.getStart(), end: call.expression.getEnd(), text: "new URL" }];
  for (const use of uses) {
    const name = use.name.text;
    const template = name === "query" && queryIsObject ? QUERY_OBJECT : Object.hasOwn(known, name) ? known[name] : undefined;
    if (template === undefined || isAssignmentTarget(use)) {
      return { reason: `The property ${name} of the result has no equivalent here.` };
    }
    const receiver = use.expression;
    const [before = "", ...after] = template.split("$0");
    if (after.length > 1 && !ts.isIdentifier(receiver)) {
      return { reason: "Store the result in a variable first." };
    }
    if (before !== "") {
      edits.push({ start: receiver.getStart(), end: receiver.getStart(), text: before });
    }
    edits.push({ start: receiver.getEnd(), end: use.getEnd(), text: after.join(receiver.getText()) });
  }
  const literal = unwrap(address);
  if (isRequest) {
    // A request has only a path. Joining, unlike a base address, keeps a path that starts with two slashes.
    edits.push({ start: address.getStart(), end: address.getStart(), text: "'http://localhost' + " });
  } else if (ts.isStringLiteralLike(literal) && !URL.canParse(literal.text)) {
    return { reason: "The address is relative, and new URL() needs a complete one." };
  }
  if (parseQuery) {
    edits.push({ start: address.getEnd(), end: parseQuery.getEnd(), text: "" });
  }
  return edits.some((edit) => hasComment(edit, call))
    ? { reason: "A comment inside the call would be lost." }
    : { edits: joinTouching(edits) };
}

/** The places that read a property of the result, or undefined if the result goes anywhere else. */
function usesOfResult(call: ts.CallExpression, resolver: NodeApiResolver): ts.PropertyAccessExpression[] | undefined {
  const { parent } = outermost(call);
  if (ts.isPropertyAccessExpression(parent)) {
    return parent.questionDotToken ? undefined : [parent];
  }
  if (!ts.isVariableDeclaration(parent) || !ts.isIdentifier(parent.name) || parent.type) {
    return undefined;
  }
  const statement = parent.parent.parent;
  const isLocal = ts.isVariableStatement(statement) && !statement.modifiers?.length;
  if (!isLocal || resolver.initializerOf(parent.name) !== parent.initializer) {
    return undefined;
  }
  const uses: ts.PropertyAccessExpression[] = [];
  for (const reference of resolver.references.get(parent) ?? []) {
    const access = reference.parent;
    if (!ts.isPropertyAccessExpression(access) || access.expression !== reference || access.questionDotToken) {
      return undefined;
    }
    uses.push(access);
  }
  return uses;
}

/** `req.url` and `request.url`, which hold a path without a host. */
function isRequestUrl(node: ts.Expression): boolean {
  const value = unwrap(node);
  if (!ts.isPropertyAccessExpression(value) || value.name.text !== "url") {
    return false;
  }
  const owner = ts.isPropertyAccessExpression(value.expression) ? value.expression.name : value.expression;
  return ts.isIdentifier(owner) && /^(?:req|request)$/i.test(owner.text);
}

/** Edits at one position must keep their order when they are sorted again. */
function joinTouching(edits: readonly TextEdit[]): TextEdit[] {
  const result: TextEdit[] = [];
  for (const edit of [...edits].sort((left, right) => left.start - right.start || left.end - right.end)) {
    const last = result.at(-1);
    if (last?.end === edit.start) {
      result[result.length - 1] = { start: last.start, end: edit.end, text: last.text + edit.text };
    } else {
      result.push(edit);
    }
  }
  return result;
}
