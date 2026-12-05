import ts from "typescript";

interface Placeholder {
  /** Zero-based argument position. */
  readonly argument: number;
  readonly start: number;
  readonly end: number;
  /** The placeholder is a call argument in the template, so it never needs parentheses. */
  readonly isolated: boolean;
}

export interface ExpressionTemplate {
  readonly text: string;
  readonly placeholders: readonly Placeholder[];
  readonly argumentCount: number;
  /** Global names that the expression relies on. */
  readonly globals: readonly string[];
  /** `logical` is `&&`, `alternative` is `||`, which needs parentheses next to `&&`. */
  readonly form: "primary" | "comparison" | "logical" | "alternative" | "conditional";
}

/** Reads `typeof $1 === 'string'`. Returns undefined when the text is not a usable expression. */
export function parseTemplate(text: string): ExpressionTemplate | undefined {
  const file = ts.createSourceFile("template.js", `(${text})`, ts.ScriptTarget.Latest, true);
  const [statement] = file.statements;
  if (
    file.statements.length !== 1 ||
    !statement ||
    !ts.isExpressionStatement(statement) ||
    !ts.isParenthesizedExpression(statement.expression) ||
    statement.expression.getEnd() !== file.text.length
  ) {
    return undefined;
  }
  const root = statement.expression.expression;
  const form = formOf(root);
  if (!form) {
    return undefined;
  }
  const placeholders: Placeholder[] = [];
  const globals = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      const position = /^\$(\d)$/.exec(node.text)?.[1];
      if (position !== undefined) {
        placeholders.push({
          argument: Number(position) - 1,
          start: node.getStart() - 1,
          end: node.getEnd() - 1,
          isolated: ts.isCallExpression(node.parent) && node.parent.expression !== node,
        });
      } else if (!(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) && node.text !== "undefined") {
        globals.add(node.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
  const used = new Set(placeholders.map((placeholder) => placeholder.argument));
  const complete = [...used].every((argument) => argument < used.size);
  return complete && used.size > 0
    ? { text, placeholders, argumentCount: used.size, globals: [...globals], form }
    : undefined;
}

function formOf(node: ts.Expression): ExpressionTemplate["form"] | undefined {
  if (ts.isCallExpression(node) || ts.isPropertyAccessExpression(node)) {
    return "primary";
  }
  if (ts.isConditionalExpression(node)) {
    return "conditional";
  }
  if (!ts.isBinaryExpression(node)) {
    return undefined;
  }
  switch (node.operatorToken.kind) {
    case ts.SyntaxKind.EqualsEqualsToken:
    case ts.SyntaxKind.EqualsEqualsEqualsToken:
    case ts.SyntaxKind.ExclamationEqualsToken:
    case ts.SyntaxKind.ExclamationEqualsEqualsToken:
    case ts.SyntaxKind.InstanceOfKeyword:
      return "comparison";
    case ts.SyntaxKind.AmpersandAmpersandToken:
      return "logical";
    case ts.SyntaxKind.BarBarToken:
      return "alternative";
    default:
      return undefined;
  }
}

/** Whether an expression of this form can replace `node` without parentheses. */
export function fitsWithoutParentheses(form: ExpressionTemplate["form"], node: ts.Node): boolean {
  if (form === "primary") {
    return true;
  }
  const { parent } = node;
  if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) {
    return parent.expression !== node;
  }
  if (ts.isBinaryExpression(parent)) {
    const operator = parent.operatorToken.kind;
    const isAssignment = operator >= ts.SyntaxKind.FirstAssignment && operator <= ts.SyntaxKind.LastAssignment;
    return (
      (isAssignment && parent.right === node) ||
      (form !== "conditional" && form !== "alternative" &&
        (operator === ts.SyntaxKind.AmpersandAmpersandToken || operator === ts.SyntaxKind.BarBarToken)) ||
      (form === "alternative" && operator === ts.SyntaxKind.BarBarToken) ||
      (operator === ts.SyntaxKind.QuestionQuestionToken && form === "comparison")
    );
  }
  return (
    ts.isArrayLiteralExpression(parent) ||
    ts.isArrowFunction(parent) ||
    (ts.isConditionalExpression(parent) && !(form === "conditional" && parent.condition === node)) ||
    ts.isDoStatement(parent) ||
    ts.isExpressionStatement(parent) ||
    ts.isIfStatement(parent) ||
    ts.isParenthesizedExpression(parent) ||
    (ts.isPropertyAssignment(parent) && parent.initializer === node) ||
    ts.isReturnStatement(parent) ||
    ts.isTemplateSpan(parent) ||
    ts.isVariableDeclaration(parent) ||
    ts.isWhileStatement(parent)
  );
}

/** Whether an argument can stand next to any operator as it is. */
export function isSimpleOperand(node: ts.Expression): boolean {
  return (
    ts.isIdentifier(node) ||
    node.kind === ts.SyntaxKind.ThisKeyword ||
    ts.isPropertyAccessExpression(node) ||
    ts.isElementAccessExpression(node) ||
    ts.isCallExpression(node) ||
    ts.isParenthesizedExpression(node) ||
    ts.isStringLiteralLike(node)
  );
}
