import ts from "typescript";
import type { BindingRemoval, TextEdit } from "../../models/sourceAnalysis";
import type { SourceFixAction } from "../../models/sourceRule";
import { isAssignmentTarget, unwrap, type NamedBinding } from "../parser/nodeApiResolver";
import { findProperty, invocationOf } from "./callConditions";
import { changeArguments, removeCall, replaceAbsence, replaceValue } from "./callFixes";
import { fitsWithoutParentheses, isSimpleOperand, parseTemplate } from "./expressionTemplate";
import { hasComment, isOptionalChain, matchQuotes, obstacleIn, type Action, type FixContext, type FixResult } from "./fixSupport";
import { useHelper } from "./helperFix";
import { replaceUrlParse } from "./urlFix";

/** Changes one use of an API that is reached through its module, such as `util.isArray`. */
export function fixReference(node: ts.Expression, action: SourceFixAction, context: FixContext): FixResult {
  if (isAssignmentTarget(node)) {
    return { reason: "The API is overwritten or deleted here." };
  }
  switch (action.kind) {
    case "rename":
      return renameMember(node, action, context);
    case "call":
      return replaceCallee(node, action, context);
    case "expression":
      return replaceCall(node, action, context);
    case "helper":
      return useHelper(node, action, context);
    case "add-new":
      return addNew(node);
    case "arguments":
      return changeArguments(node, action, context);
    case "remove-call":
      return removeCall(node);
    case "value":
      return replaceValue(node, action, context);
    case "absence":
      return replaceAbsence(node, action, context);
    case "url-parse":
      return replaceUrlParse(node, context);
    default:
      return { reason: "This change does not fit the way the API is used." };
  }
}

/**
 * Changes a name that was imported or destructured, together with all its uses.
 * Leaving the import behind would fail on a release that no longer exports it.
 */
export function fixBinding(binding: NamedBinding, action: SourceFixAction, context: FixContext): FixResult {
  if (action.kind === "rename") {
    return renameBinding(binding, action);
  }
  if (isExported(binding)) {
    return { reason: "Other files can import this name from here." };
  }
  const edits: TextEdit[] = [];
  const additions: TextEdit[] = [];
  for (const identifier of context.resolver.references.get(binding) ?? []) {
    if (isInType(identifier) || ts.isShorthandPropertyAssignment(identifier.parent) || ts.isExportSpecifier(identifier.parent)) {
      return { reason: "The imported name is also used as a type, exported or put into an object." };
    }
    const fix = fixReference(identifier, action, context);
    if ("reason" in fix) {
      return fix;
    }
    edits.push(...fix.edits);
    additions.push(...(fix.additions ?? []));
  }
  const removal = removeBinding(binding);
  return removal ? { edits, removals: [removal], additions } : { reason: "The import cannot be removed safely." };
}

/** `export const { isArray } = util`. */
function isExported(binding: NamedBinding): boolean {
  let node: ts.Node = binding;
  while (ts.isBindingElement(node) || ts.isBindingName(node) || ts.isVariableDeclaration(node) || ts.isVariableDeclarationList(node)) {
    node = node.parent;
  }
  return ts.isVariableStatement(node) && node.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword) === true;
}

export function fixModule(
  specifier: ts.StringLiteralLike,
  action: Action<"module">,
  context: FixContext,
): FixResult {
  const { parent } = specifier;
  // A slash at the end selects a package from npm, which has no prefix.
  const name = specifier.text.startsWith("node:") && !action.to.endsWith("/") ? `node:${action.to}` : action.to;
  const edits: TextEdit[] = [{ start: specifier.getStart() + 1, end: specifier.getEnd() - 1, text: name }];
  if (action.property === undefined) {
    return { edits };
  }
  if (!ts.isCallExpression(parent) || !context.resolver.isRequire(parent)) {
    return { reason: `Import ${action.property} from ${action.to} and adapt the import form.` };
  }
  return { edits: [...edits, { start: parent.getEnd(), end: parent.getEnd(), text: `.${action.property}` }] };
}

function renameMember(node: ts.Expression, action: Action<"rename">, { sourceFile, resolver }: FixContext): FixResult {
  if (ts.isIdentifier(node)) {
    if (resolver.declarationOf(node)) {
      return { reason: "The function is used through its own name here, which other calls may share." };
    }
    if (ts.isShorthandPropertyAssignment(node.parent)) {
      return { reason: "The name is also an object property here." };
    }
    return resolver.isGlobalAt(action.to, node)
      ? { edits: [{ start: node.getStart(), end: node.getEnd(), text: action.to }] }
      : { reason: `${action.to} means something else here.` };
  }
  if (!ts.isPropertyAccessExpression(node)) {
    return { reason: "The API is accessed with brackets." };
  }
  const edits: TextEdit[] = [{ start: node.name.getStart(), end: node.name.getEnd(), text: action.to }];
  if (action.dropNew) {
    const call = invocationOf(node);
    if (!call || obstacleIn(call) !== undefined) {
      return { reason: "The class is not called directly." };
    }
    if (ts.isNewExpression(call)) {
      edits.unshift({ start: call.getStart(), end: call.expression.getStart(), text: "" });
    }
  }
  if (action.addOption) {
    const { argument, property, value } = action.addOption;
    const options = invocationOf(node)?.arguments?.[argument];
    const object = options && unwrap(options);
    const last = object && ts.isObjectLiteralExpression(object) ? object.properties.at(-1) : undefined;
    if (!object || !ts.isObjectLiteralExpression(object) || !last || object.properties.some(ts.isSpreadAssignment)) {
      return { reason: "The options are not written out in the call." };
    }
    if (!findProperty(object, property)) {
      const separator = isMultiline(object, sourceFile) ? `,${lineIndent(last, sourceFile)}` : ", ";
      edits.push({ start: last.getEnd(), end: last.getEnd(), text: `${separator}${property}: ${value}` });
    }
  }
  return { edits };
}

function renameBinding(binding: NamedBinding, action: Action<"rename">): FixResult {
  if (action.addOption) {
    return { reason: "The function is used through its own name here, which other calls may share." };
  }
  const local = binding.name.getText();
  const span = { start: binding.getStart(), end: binding.getEnd() };
  const path = action.to.split(".");
  if (ts.isImportSpecifier(binding)) {
    if (path.length > 1) {
      return { reason: `Import ${path[0]} instead and use ${action.to}.` };
    }
    const type = binding.isTypeOnly ? "type " : "";
    return { edits: [{ ...span, text: `${type}${local === action.to ? local : `${action.to} as ${local}`}` }] };
  }
  const last = path.pop() ?? "";
  const inner = local === last ? last : `${last}: ${local}`;
  return { edits: [{ ...span, text: path.reduceRight((text, name) => `${name}: { ${text} }`, inner) }] };
}

/** Replaces only the callee, so arguments keep their formatting and comments. */
function replaceCallee(node: ts.Expression, action: Action<"call">, { resolver }: FixContext): FixResult {
  const [root = ""] = action.to.split(".");
  if (!resolver.isGlobalAt(root, node)) {
    return { reason: `${root} means something else here.` };
  }
  const invocation = invocationOf(node);
  if (!invocation) {
    return action.asValue && !isInType(node) && !ts.isShorthandPropertyAssignment(node.parent)
      ? { edits: [{ start: node.getStart(), end: node.getEnd(), text: action.to }] }
      : { reason: "The function is passed on as a value, so its later arguments are unknown." };
  }
  const count = invocation.arguments?.length ?? 0;
  const obstacle = obstacleIn(invocation);
  if (obstacle !== undefined) {
    return { reason: obstacle };
  }
  if (count < action.minArguments || count > action.maxArguments) {
    return { reason: `The call has ${count} arguments, which the replacement does not support.` };
  }
  const span = { start: invocation.getStart(), end: invocation.expression.getEnd() };
  return hasComment(span, invocation)
    ? { reason: "A comment inside the call would be lost." }
    : { edits: [{ ...span, text: action.to }] };
}

function replaceCall(node: ts.Expression, action: Action<"expression">, context: FixContext): FixResult {
  const template = parseTemplate(action.template);
  if (!template) {
    throw new Error(`Invalid template ${action.template}`);
  }
  const shadowed = template.globals.find((name) => !context.resolver.isGlobalAt(name, node));
  if (shadowed !== undefined) {
    return { reason: `${shadowed} means something else here.` };
  }
  const call = invocationOf(node);
  if (!call) {
    return { reason: "The function is passed on as a value." };
  }
  const obstacle = obstacleIn(call);
  if (obstacle !== undefined) {
    return { reason: obstacle };
  }
  const values = call.arguments ?? [];
  if (values.length !== template.argumentCount) {
    return { reason: `The call has ${values.length} arguments, which the replacement does not support.` };
  }

  // The text between the arguments is replaced piece by piece, so the arguments stay untouched.
  const inOrder =
    template.placeholders.length === values.length &&
    template.placeholders.every((placeholder, index) => placeholder.argument === index);
  const repeatable = values.every(
    (value) => isRepeatable(value, action.repeatProperties === true) && !context.rewrittenCalls.has(value),
  );
  if (!inOrder && !repeatable) {
    return { reason: "The argument would be evaluated twice. Store it in a variable first." };
  }
  const wrap = !fitsWithoutParentheses(template.form, call);
  const text = matchQuotes(template.text, context.sourceFile);
  const pieces: (string | ts.Expression)[] = [wrap ? "(" : ""];
  let position = 0;
  for (const placeholder of template.placeholders) {
    const value = values[placeholder.argument];
    if (!value) {
      throw new Error(`Invalid template ${action.template}`);
    }
    const bare = placeholder.isolated || (isSimpleOperand(value) && !context.rewrittenCalls.has(unwrap(value)));
    pieces.push(`${text.slice(position, placeholder.start)}${bare ? "" : "("}`, value, bare ? "" : ")");
    position = placeholder.end;
  }
  pieces.push(`${text.slice(position)}${wrap ? ")" : ""}`);

  if (!inOrder) {
    const replacement = pieces.map((piece) => (typeof piece === "string" ? piece : piece.getText())).join("");
    const span = { start: call.getStart(), end: call.getEnd() };
    return hasComment(span, call)
      ? { reason: "A comment inside the call would be lost." }
      : { edits: [{ ...span, text: replacement }] };
  }
  const edits: TextEdit[] = [];
  let start = call.getStart();
  let pending = "";
  for (const piece of pieces) {
    if (typeof piece === "string") {
      pending += piece;
    } else {
      edits.push({ start, end: piece.getStart(), text: pending });
      start = piece.getEnd();
      pending = "";
    }
  }
  edits.push({ start, end: call.getEnd(), text: pending });
  return edits.some((edit) => hasComment(edit, call))
    ? { reason: "A comment inside the call would be lost." }
    : { edits };
}

/** Reading a property twice is safe unless a getter has an effect, so a rule has to allow it. */
function isRepeatable(value: ts.Expression, properties: boolean): boolean {
  return (
    ts.isIdentifier(value) ||
    (properties && ts.isPropertyAccessExpression(value) && !value.questionDotToken && isRepeatable(value.expression, true))
  );
}

function addNew(node: ts.Expression): FixResult {
  const call = invocationOf(node);
  if (!call || ts.isNewExpression(call)) {
    return { reason: "The class is not called directly." };
  }
  // `new require("zlib").Deflate()` would call `new` on require.
  let root = call.expression;
  while (ts.isPropertyAccessExpression(root)) {
    root = root.expression;
  }
  if (!ts.isIdentifier(root) || isOptionalChain(call)) {
    return { reason: "The class is not called through a plain name." };
  }
  return { edits: [{ start: call.getStart(), end: call.getStart(), text: "new " }] };
}

function removeBinding(binding: NamedBinding): BindingRemoval | undefined {
  const list = binding.parent;
  if (ts.isArrayBindingPattern(list)) {
    return undefined;
  }
  const elements: readonly ts.Node[] = list.elements;
  if (elements.some((element) => ts.isBindingElement(element) && element.dotDotDotToken)) {
    return undefined; // Removing a name would add it to the rest object.
  }
  const spans = elements.map((element) => ({ start: element.getStart(), end: element.getEnd() }));
  const whenEmpty = emptyListRemoval(list);
  return whenEmpty && { elements: spans, index: elements.indexOf(binding), whenEmpty };
}

function emptyListRemoval(list: ts.NamedImports | ts.ObjectBindingPattern): BindingRemoval["whenEmpty"] | undefined {
  if (ts.isNamedImports(list)) {
    const clause = list.parent;
    return clause.name
      ? { start: clause.name.getEnd(), end: list.getEnd() }
      : { start: clause.parent.getStart(), end: clause.parent.getEnd() };
  }
  const declaration = list.parent;
  if (!ts.isVariableDeclaration(declaration)) {
    return undefined; // A nested pattern.
  }
  const statement = declaration.parent.parent;
  const removable = ts.isVariableStatement(statement) && statement.declarationList.declarations.length === 1;
  // `const {} = require("util")` is valid, so other declarations only lose the names.
  return removable && !statement.modifiers?.length
    ? { start: statement.getStart(), end: statement.getEnd() }
    : { start: list.getStart() + 1, end: list.getEnd() - 1 };
}

export function isInType(node: ts.Node): boolean {
  for (let current = node.parent; !ts.isSourceFile(current); current = current.parent) {
    if (ts.isTypeNode(current) && !ts.isExpressionWithTypeArguments(current)) {
      return true;
    }
    if (ts.isStatement(current)) {
      return ts.isInterfaceDeclaration(current) || ts.isTypeAliasDeclaration(current);
    }
  }
  return false;
}

function isMultiline(node: ts.Node, sourceFile: ts.SourceFile): boolean {
  return /\n/.test(sourceFile.text.slice(node.getStart(), node.getEnd()));
}

/** The line break and indentation in front of a property, or a space if it shares its line. */
function lineIndent(node: ts.Node, sourceFile: ts.SourceFile): string {
  return /\r?\n[ \t]*$/.exec(sourceFile.text.slice(0, node.getStart()))?.[0] ?? " ";
}
