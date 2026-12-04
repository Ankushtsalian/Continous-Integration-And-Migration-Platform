import ts from "typescript";
import { RulePackError } from "../rules/loader/fields";
import { lineOf, parseSource } from "./parser/sourceParser";
import { unwrap } from "./parser/nodeApiResolver";

/** Constants can be used many times, so a small file could describe a huge value. */
const MAX_VALUES = 200_000;
const EXPLANATION = "CIMP reads rule packs as data and never runs them, so use only literal values and constants.";

/**
 * Reads the value that a JavaScript or TypeScript file exports, without running
 * the file. Accepts literals, constants of the same file, spreads and joined text.
 */
export function readRuleModule(file: string, text: string): unknown {
  const { sourceFile, syntaxError } = parseSource(file, text);
  if (syntaxError) {
    throw new RulePackError(`Line ${syntaxError.line} has a syntax error.`);
  }
  const constants = new Map<string, ts.Expression>();
  const exported: ts.Expression[] = [];
  for (const statement of sourceFile.statements) {
    if (ts.isVariableStatement(statement) && statement.declarationList.flags & ts.NodeFlags.Const) {
      for (const { name, initializer } of statement.declarationList.declarations) {
        if (ts.isIdentifier(name) && initializer) {
          constants.set(name.text, initializer);
        }
      }
    } else if (ts.isExportAssignment(statement)) {
      exported.push(statement.expression);
    } else if (ts.isExpressionStatement(statement) && isModuleExports(statement.expression)) {
      exported.push(statement.expression.right);
    }
  }
  const [value] = exported;
  if (!value || exported.length > 1) {
    throw new RulePackError('The file needs exactly one "export default" or "module.exports =".');
  }
  return new Evaluator(sourceFile, constants).evaluate(value);
}

class Evaluator {
  private readonly active = new Set<string>();
  private values = 0;

  public constructor(
    private readonly sourceFile: ts.SourceFile,
    private readonly constants: ReadonlyMap<string, ts.Expression>,
  ) {}

  public evaluate(expression: ts.Expression): unknown {
    const node = unwrap(expression);
    this.values += 1;
    if (this.values > MAX_VALUES) {
      throw new RulePackError("The rule pack is too large.");
    }
    if (ts.isStringLiteralLike(node)) {
      return node.text;
    }
    if (ts.isNumericLiteral(node)) {
      return Number(node.text);
    }
    switch (node.kind) {
      case ts.SyntaxKind.TrueKeyword:
        return true;
      case ts.SyntaxKind.FalseKeyword:
        return false;
      case ts.SyntaxKind.NullKeyword:
        return null;
    }
    if (ts.isIdentifier(node)) {
      return this.evaluateConstant(node);
    }
    if (ts.isArrayLiteralExpression(node)) {
      return node.elements.flatMap((element) => {
        if (!ts.isSpreadElement(element)) {
          return [this.evaluate(element)];
        }
        const items = this.evaluate(element.expression);
        return Array.isArray(items) ? (items as unknown[]) : this.refuse(element);
      });
    }
    if (ts.isObjectLiteralExpression(node)) {
      return Object.fromEntries(node.properties.flatMap((property) => this.evaluateProperty(property)));
    }
    if (ts.isTemplateExpression(node)) {
      return node.templateSpans.reduce(
        (text, span) => text + this.evaluateText(span.expression) + span.literal.text,
        node.head.text,
      );
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      return this.evaluateText(node.left) + this.evaluateText(node.right);
    }
    return this.refuse(node);
  }

  private evaluateProperty(property: ts.ObjectLiteralElementLike): [string, unknown][] {
    if (ts.isSpreadAssignment(property)) {
      const value = this.evaluate(property.expression);
      return typeof value === "object" && value !== null && !Array.isArray(value)
        ? Object.entries(value)
        : this.refuse(property);
    }
    if (ts.isShorthandPropertyAssignment(property)) {
      return [[property.name.text, this.evaluate(property.name)]];
    }
    return ts.isPropertyAssignment(property) &&
      (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name) || ts.isNumericLiteral(property.name))
      ? [[property.name.text, this.evaluate(property.initializer)]]
      : this.refuse(property);
  }

  private evaluateConstant(identifier: ts.Identifier): unknown {
    const value = this.constants.get(identifier.text);
    if (!value || this.active.has(identifier.text)) {
      return this.refuse(identifier);
    }
    this.active.add(identifier.text);
    const result = this.evaluate(value);
    this.active.delete(identifier.text);
    return result;
  }

  private evaluateText(expression: ts.Expression): string {
    const value = this.evaluate(expression);
    return typeof value === "string" ? value : this.refuse(expression);
  }

  private refuse(node: ts.Node): never {
    throw new RulePackError(`Line ${lineOf(this.sourceFile, node.getStart())} cannot be used. ${EXPLANATION}`);
  }
}

function isModuleExports(node: ts.Expression): node is ts.BinaryExpression {
  return (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isPropertyAccessExpression(node.left) &&
    ts.isIdentifier(node.left.expression) &&
    node.left.expression.text === "module" &&
    node.left.name.text === "exports"
  );
}
