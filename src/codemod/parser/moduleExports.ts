import ts from "typescript";
import { isAssignmentTarget, isName, moduleReference, NodeApiResolver, type ApiReference } from "./nodeApiResolver";
import type { ParsedSource } from "./sourceParser";

/** What a file gives to the files that load it, as far as its own text says so. */
export interface ModuleExports {
  readonly isModule: boolean;
  /** Null for a name that is something of the file itself, and not passed on from elsewhere. */
  readonly names: ReadonlyMap<string, ApiReference | null>;
  /** `module.exports = require("util")`. */
  readonly whole?: ApiReference;
  /** `export * from "util"`. */
  readonly stars: readonly ApiReference[];
}

/**
 * Finds names that a file only passes on, such as `exports.isArray = util.isArray`. Gives
 * up on a file that builds its exports in a way that only running it would show.
 */
export function readExports(parsed: ParsedSource): ModuleExports | undefined {
  const resolver = new NodeApiResolver(parsed);
  const { sourceFile } = parsed;
  const result = ts.isExternalModule(sourceFile) ? readModule(sourceFile, resolver) : readCommonJs(sourceFile, resolver);
  return result && (result.whole || result.stars.length > 0 || [...result.names.values()].some(Boolean)) ? result : undefined;
}

function readModule(sourceFile: ts.SourceFile, resolver: NodeApiResolver): ModuleExports {
  const names = new Map<string, ApiReference | null>();
  const stars: ApiReference[] = [];
  let whole: ApiReference | undefined;
  const addBinding = (name: ts.BindingName): void => {
    if (ts.isIdentifier(name)) {
      names.set(name.text, plain(resolver.resolve(name)));
      return;
    }
    for (const element of name.elements) {
      if (ts.isBindingElement(element)) {
        addBinding(element.name);
      }
    }
  };
  for (const statement of sourceFile.statements) {
    if (ts.isExportDeclaration(statement)) {
      const { exportClause, moduleSpecifier, isTypeOnly } = statement;
      const origin = moduleReference(moduleSpecifier);
      if (isTypeOnly) {
        continue;
      }
      if (!exportClause) {
        stars.push(...(origin ? [origin] : []));
      } else if (ts.isNamespaceExport(exportClause)) {
        names.set(exportClause.name.text, origin ?? null);
      } else {
        for (const element of exportClause.elements.filter((item) => !item.isTypeOnly)) {
          const local = element.propertyName ?? element.name;
          const reference = moduleSpecifier
            ? resolver.resolveBinding(element)
            : ts.isIdentifier(local)
              ? resolver.resolve(local)
              : undefined;
          names.set(element.name.text, plain(reference));
        }
      }
    } else if (ts.isExportAssignment(statement)) {
      const reference = plain(resolver.resolve(statement.expression));
      if (!statement.isExportEquals) {
        names.set("default", reference);
      } else if (reference) {
        whole = reference;
      }
    } else if (ts.canHaveModifiers(statement) && hasModifier(statement, ts.SyntaxKind.ExportKeyword)) {
      if (ts.isVariableStatement(statement)) {
        statement.declarationList.declarations.forEach(({ name }) => addBinding(name));
      } else if (hasModifier(statement, ts.SyntaxKind.DefaultKeyword)) {
        names.set("default", null);
      } else if ("name" in statement && statement.name && ts.isIdentifier(statement.name as ts.Node)) {
        names.set((statement.name as ts.Identifier).text, null);
      }
    }
  }
  return { isModule: true, names, stars, ...(whole ? { whole } : {}) };
}

function readCommonJs(sourceFile: ts.SourceFile, resolver: NodeApiResolver): ModuleExports | undefined {
  const names = new Map<string, ApiReference | null>();
  let whole: ApiReference | undefined;
  let replaced = false;
  let unclear = false;

  const replaceAll = (value: ts.Expression): void => {
    unclear ||= replaced;
    replaced = true;
    names.clear();
    if (!ts.isObjectLiteralExpression(value)) {
      whole = plain(resolver.resolve(value)) ?? undefined;
      return;
    }
    for (const property of value.properties) {
      if (ts.isSpreadAssignment(property) || !property.name || ts.isComputedPropertyName(property.name)) {
        names.clear(); // It can replace every name in front of it.
      } else if (ts.isPropertyAssignment(property)) {
        names.set(nameOf(property.name), plain(resolver.resolve(property.initializer)));
      } else {
        names.set(nameOf(property.name), ts.isShorthandPropertyAssignment(property) ? plain(resolver.resolve(property.name)) : null);
      }
    }
  };

  const readUse = (root: ts.Expression, isBare: boolean): void => {
    const { parent } = root;
    const isMember = (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === root;
    const name = !isMember
      ? undefined
      : ts.isPropertyAccessExpression(parent)
        ? parent.name.text
        : ts.isStringLiteralLike(parent.argumentExpression)
          ? parent.argumentExpression.text
          : undefined;
    if (isMember) {
      if (!isAssignmentTarget(parent)) {
        return; // Reading changes nothing.
      }
      const value = topLevelValue(parent);
      if (name === undefined) {
        unclear = true;
      } else {
        // A name that is assigned twice, or only under a condition, can be either value.
        names.set(name, value && !names.has(name) ? plain(resolver.resolve(value)) : null);
      }
      return;
    }
    const value = isAssignmentTarget(root) ? topLevelValue(root) : undefined;
    if (isBare && value) {
      // `exports = module.exports = value`. Alone, it would cut the connection.
      unclear ||= !ts.isBinaryExpression(parent) || !ts.isBinaryExpression(parent.right) || !isModuleExports(parent.right.left);
    } else if (value) {
      replaceAll(value);
    } else {
      const call = ts.isCallExpression(parent) ? parent : undefined;
      const [, key] = call?.arguments ?? [];
      unclear ||= !(call?.expression.getText() === "Object.defineProperty" && key && ts.isStringLiteralLike(key) && key.text === "__esModule");
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) && isModuleExports(node) && !isDeclared(node.expression, resolver)) {
      readUse(node, false);
      return;
    }
    if (ts.isIdentifier(node) && node.text === "exports" && (!isName(node) || ts.isShorthandPropertyAssignment(node.parent)) && !isDeclared(node, resolver)) {
      readUse(node, true);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return unclear ? undefined : { isModule: false, names, stars: [], ...(whole ? { whole } : {}) };
}

/** The value of an assignment that always runs when the file is loaded: `a = b = value;`. */
function topLevelValue(target: ts.Node): ts.Expression | undefined {
  let assignment = target.parent;
  if (!isAssignment(assignment) || assignment.left !== target) {
    return undefined;
  }
  let value = assignment.right;
  while (isAssignment(value)) {
    value = value.right;
  }
  while (isAssignment(assignment.parent)) {
    assignment = assignment.parent;
  }
  return ts.isExpressionStatement(assignment.parent) && ts.isSourceFile(assignment.parent.parent) ? value : undefined;
}

function isAssignment(node: ts.Node): node is ts.BinaryExpression {
  return ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken;
}

function isModuleExports(node: ts.Node): node is ts.PropertyAccessExpression {
  return (
    ts.isPropertyAccessExpression(node) &&
    node.name.text === "exports" &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "module"
  );
}

function isDeclared(node: ts.Node, resolver: NodeApiResolver): boolean {
  return ts.isIdentifier(node) && resolver.declarationOf(node) !== undefined;
}

function nameOf(name: ts.PropertyName): string {
  return ts.isComputedPropertyName(name) ? "" : name.text;
}

function hasModifier(statement: ts.HasModifiers, kind: ts.SyntaxKind): boolean {
  return statement.modifiers?.some((modifier) => modifier.kind === kind) === true;
}

/** Without the facts about this file, which mean nothing to another one. */
function plain(reference: ApiReference | undefined): ApiReference | null {
  return reference ? { module: reference.module, path: reference.path } : null;
}
