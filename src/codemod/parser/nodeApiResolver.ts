import ts from "typescript";
import type { ParsedSource } from "./sourceParser";

export type NamedBinding = ts.BindingElement | ts.ImportSpecifier;

/** A Node.js API, for example module `fs` and path `promises.rmdir`. */
export interface ApiReference {
  readonly module: string;
  readonly path: readonly string[];
  /** Set when the expression is a name that was imported or destructured directly. */
  readonly binding?: NamedBinding;
  /** The expression is a variable that holds the API. */
  readonly alias?: boolean;
}

/** Submodules that are also properties of their parent, with the same content. */
const SUBMODULES: ReadonlySet<string> = new Set(["fs/promises", "dns/promises", "stream/promises", "util/types"]);

/**
 * Follows names to the built-in module they come from. It gives up on anything
 * that is reassigned, passed as a parameter or computed, and never guesses.
 */
export class NodeApiResolver {
  /** Every identifier in the file that refers to a declaration, including in types. */
  public readonly references = new Map<ts.Node, ts.Identifier[]>();
  private readonly checker: ts.TypeChecker;
  private readonly reassigned = new Set<ts.Symbol>();

  public constructor({ sourceFile, checker }: ParsedSource) {
    this.checker = checker;
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node)) {
        this.recordIdentifier(node);
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }

  public resolve(expression: ts.Expression): ApiReference | undefined {
    const node = unwrap(expression);
    if (ts.isIdentifier(node)) {
      return this.resolveIdentifier(node);
    }
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.name)) {
      return member(this.resolve(node.expression), node.name.text);
    }
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
      return member(this.resolve(node.expression), node.argumentExpression.text);
    }
    if (ts.isAwaitExpression(node)) {
      const call = unwrap(node.expression);
      return ts.isCallExpression(call) && call.expression.kind === ts.SyntaxKind.ImportKeyword
        ? moduleReference(call.arguments[0])
        : undefined;
    }
    return ts.isCallExpression(node) && this.isRequire(node) ? moduleReference(node.arguments[0]) : undefined;
  }

  public resolveBinding(binding: NamedBinding | ts.ExportSpecifier): ApiReference | undefined {
    if (ts.isBindingElement(binding)) {
      return this.resolveBindingElement(binding);
    }
    const declaration = ts.isImportSpecifier(binding) ? binding.parent.parent.parent : binding.parent.parent;
    return member(moduleReference(declaration.moduleSpecifier), (binding.propertyName ?? binding.name).text);
  }

  public isRequire(node: ts.CallExpression): boolean {
    return (
      ts.isIdentifier(node.expression) &&
      node.expression.text === "require" &&
      node.arguments.length === 1 &&
      !this.declarationOf(node.expression)
    );
  }

  /** Whether a global name still means the global at this position. */
  public isGlobalAt(name: string, location: ts.Node): boolean {
    const local = this.checker
      .getSymbolsInScope(location, ts.SymbolFlags.Value | ts.SymbolFlags.Alias)
      .find((symbol) => symbol.name === name && realDeclaration(symbol));
    if (!local) {
      return true;
    }
    const declared = this.resolveSymbol(local);
    const origin = name === "Buffer" ? "buffer" : name === "URL" ? "url" : undefined;
    return origin !== undefined && declared?.module === origin && declared.path.join(".") === name;
  }

  public declarationOf(identifier: ts.Identifier): ts.Declaration | undefined {
    const symbol = this.symbolOf(identifier);
    return symbol && realDeclaration(symbol);
  }

  /** What an argument is, when its declaration leaves no doubt. */
  public initializerOf(identifier: ts.Identifier): ts.Expression | undefined {
    const symbol = this.symbolOf(identifier);
    const declaration = symbol && realDeclaration(symbol);
    return symbol &&
      declaration &&
      ts.isVariableDeclaration(declaration) &&
      !this.reassigned.has(symbol) &&
      symbol.declarations?.length === 1 &&
      !isLoopVariable(declaration)
      ? declaration.initializer
      : undefined;
  }

  private resolveIdentifier(identifier: ts.Identifier): ApiReference | undefined {
    const symbol = this.symbolOf(identifier);
    return symbol && realDeclaration(symbol) ? this.resolveSymbol(symbol) : globalReference(identifier.text);
  }

  private resolveSymbol(symbol: ts.Symbol): ApiReference | undefined {
    const declaration = realDeclaration(symbol);
    if (!declaration || symbol.declarations?.length !== 1 || this.reassigned.has(symbol)) {
      return undefined;
    }
    if (ts.isImportClause(declaration)) {
      const reference = moduleReference(declaration.parent.moduleSpecifier);
      // A file of the project can have a default export next to other names.
      return reference && isRelative(reference.module) ? { ...reference, path: ["default"] } : reference;
    }
    if (ts.isNamespaceImport(declaration)) {
      return moduleReference(declaration.parent.parent.moduleSpecifier);
    }
    if (ts.isImportEqualsDeclaration(declaration)) {
      return ts.isExternalModuleReference(declaration.moduleReference)
        ? moduleReference(declaration.moduleReference.expression)
        : undefined;
    }
    if (ts.isImportSpecifier(declaration) || ts.isBindingElement(declaration)) {
      const reference = this.resolveBinding(declaration);
      return reference && { ...reference, binding: declaration };
    }
    if (ts.isVariableDeclaration(declaration) && declaration.initializer && !isLoopVariable(declaration)) {
      const reference = this.resolve(declaration.initializer);
      return reference && { module: reference.module, path: reference.path, alias: true };
    }
    return undefined;
  }

  private resolveBindingElement(element: ts.BindingElement): ApiReference | undefined {
    const name = element.propertyName ?? element.name;
    if (element.dotDotDotToken || element.initializer || !ts.isObjectBindingPattern(element.parent)) {
      return undefined;
    }
    if (!ts.isIdentifier(name) && !ts.isStringLiteralLike(name)) {
      return undefined;
    }
    const container = element.parent.parent;
    if (ts.isBindingElement(container)) {
      return member(this.resolveBindingElement(container), name.text);
    }
    return ts.isVariableDeclaration(container) && container.initializer && !isLoopVariable(container)
      ? member(this.resolve(container.initializer), name.text)
      : undefined;
  }

  private symbolOf(identifier: ts.Identifier): ts.Symbol | undefined {
    const { parent } = identifier;
    if (ts.isShorthandPropertyAssignment(parent) && parent.name === identifier) {
      return this.checker.getShorthandAssignmentValueSymbol(parent);
    }
    if (ts.isExportSpecifier(parent)) {
      return parent.parent.parent.moduleSpecifier
        ? undefined
        : this.checker.getExportSpecifierLocalTargetSymbol(parent);
    }
    return this.checker.getSymbolAtLocation(identifier);
  }

  private recordIdentifier(identifier: ts.Identifier): void {
    if (isName(identifier) && !ts.isShorthandPropertyAssignment(identifier.parent) && !ts.isExportSpecifier(identifier.parent)) {
      return;
    }
    const symbol = this.symbolOf(identifier);
    const declaration = symbol && realDeclaration(symbol);
    if (!declaration) {
      return;
    }
    this.references.set(declaration, [...(this.references.get(declaration) ?? []), identifier]);
    if (isAssignmentTarget(identifier)) {
      this.reassigned.add(symbol);
    }
  }
}

/** Removes parentheses and type-only syntax. */
export function unwrap(expression: ts.Expression): ts.Expression {
  let node = expression;
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    node = node.expression;
  }
  return node;
}

/** The outermost expression that has the same value as this one. */
export function outermost(node: ts.Node): ts.Node {
  let current = node;
  while (
    ts.isParenthesizedExpression(current.parent) ||
    ts.isAsExpression(current.parent) ||
    ts.isNonNullExpression(current.parent) ||
    ts.isSatisfiesExpression(current.parent)
  ) {
    current = current.parent;
  }
  return current;
}

/** Whether the identifier names a declaration, property or label and is not itself an expression. */
export function isName(identifier: ts.Identifier): boolean {
  const { parent } = identifier;
  const roles = parent as { name?: ts.Node; propertyName?: ts.Node; label?: ts.Node; tagName?: ts.Node };
  return roles.name === identifier || roles.propertyName === identifier || roles.label === identifier;
}

export function isAssignmentTarget(node: ts.Node): boolean {
  const target = outermost(node);
  const { parent } = target;
  if (ts.isBinaryExpression(parent)) {
    const operator = parent.operatorToken.kind;
    return (
      parent.left === target &&
      operator >= ts.SyntaxKind.FirstAssignment &&
      operator <= ts.SyntaxKind.LastAssignment
    );
  }
  if (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) {
    return parent.operator === ts.SyntaxKind.PlusPlusToken || parent.operator === ts.SyntaxKind.MinusMinusToken;
  }
  if (ts.isForInStatement(parent) || ts.isForOfStatement(parent)) {
    return parent.initializer === target;
  }
  if (ts.isDeleteExpression(parent)) {
    return true;
  }
  // Destructuring assignment: ({ a: target } = value), [target] = value.
  if (
    (ts.isPropertyAssignment(parent) && parent.initializer === target) ||
    ts.isShorthandPropertyAssignment(parent) ||
    ts.isSpreadAssignment(parent) ||
    ts.isSpreadElement(parent)
  ) {
    return isAssignmentTarget(parent.parent);
  }
  return ts.isArrayLiteralExpression(parent) && isAssignmentTarget(parent);
}

function isLoopVariable(declaration: ts.VariableDeclaration): boolean {
  const statement = declaration.parent.parent;
  return ts.isForInStatement(statement) || ts.isForOfStatement(statement);
}

/** `module` and `exports` have symbols in CommonJS files, but nothing declares them. */
function realDeclaration(symbol: ts.Symbol): ts.Declaration | undefined {
  return symbol.declarations?.find(
    (declaration) =>
      !ts.isIdentifier(declaration) &&
      !ts.isSourceFile(declaration) &&
      !ts.isPropertyAccessExpression(declaration) &&
      !ts.isBinaryExpression(declaration),
  );
}

/** Globals that are a module, or a member of one. */
export const GLOBAL_MODULES: Readonly<Record<string, ApiReference>> = {
  Buffer: { module: "buffer", path: ["Buffer"] },
  process: { module: "process", path: [] },
};

function globalReference(name: string): ApiReference {
  return Object.hasOwn(GLOBAL_MODULES, name) ? GLOBAL_MODULES[name] : { module: "global", path: [name] };
}

export function isRelative(module: string): boolean {
  return module.startsWith("./") || module.startsWith("../") || module === "." || module === "..";
}

export function moduleReference(specifier: ts.Node | undefined): ApiReference | undefined {
  if (!specifier || !ts.isStringLiteralLike(specifier)) {
    return undefined;
  }
  const name = builtinName(specifier.text);
  const separator = name.indexOf("/");
  return SUBMODULES.has(name)
    ? { module: name.slice(0, separator), path: [name.slice(separator + 1)] }
    : { module: name, path: [] };
}

export function builtinName(specifier: string): string {
  return specifier.startsWith("node:") ? specifier.slice("node:".length) : specifier;
}

function member(container: ApiReference | undefined, name: string): ApiReference | undefined {
  if (!container) {
    return undefined;
  }
  const { module, path } = container;
  if (module === "global" && path.length === 1 && (path[0] === "globalThis" || path[0] === "global")) {
    return globalReference(name);
  }
  // `import * as x` and compiled TypeScript reach the module through `default`.
  return name === "default" && path.length === 0 && !isRelative(module) ? { module, path } : { module, path: [...path, name] };
}
