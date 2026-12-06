import ts from "typescript";
import type { BindingRemoval, CodeChange, SourceUsage } from "../../models/sourceAnalysis";
import type { SourceMatch, SourcePattern, SourceRule } from "../../models/sourceRule";
import { applyChanges, OverlappingEditsError } from "../generator/textEdits";
import {
  builtinName,
  isName,
  NodeApiResolver,
  outermost,
  unwrap,
  type ApiReference,
  type NamedBinding,
} from "../parser/nodeApiResolver";
import { lineOf, parseSource, type ParsedSource } from "../parser/sourceParser";
import type { PassedOnReference } from "../moduleGraph";
import { isFolderImport } from "../sourceFilter";
import { invocationOf, meetsCondition, meetsValueCondition } from "./callConditions";
import type { RuleIndex } from "./ruleIndex";
import { fixProperty } from "./callFixes";
import { fixBinding, fixModule, fixReference, isInType } from "./createFix";
import type { FixContext, FixResult } from "./fixSupport";

export interface SourceInput {
  readonly file: string;
  readonly text: string;
  readonly hash: string;
}

export interface SourceResult {
  readonly usages: readonly SourceUsage[];
  readonly changes: readonly CodeChange[];
  /** Uses of an API that another file names and exports. That file has to change, and not this one. */
  readonly passedOn?: readonly PassedOnUse[];
}

export interface PassedOnUse {
  readonly sourceRuleId: string;
  readonly namedIn: string;
  readonly place: string;
}

/** What the rest of the project says about a name that was loaded from another file. */
export interface ProjectContext {
  follow(reference: ApiReference): PassedOnReference | undefined;
  hashOf(file: string): string | undefined;
}

/** An API, and how it got here if it came through other files. */
type FoundReference = ApiReference & { readonly passed?: PassedOnReference };

/** A place, or a name with all its places, that one pattern matched. */
interface Hit {
  readonly rule: SourceRule;
  readonly pattern: SourcePattern;
  readonly api: string;
  readonly nodes: readonly ts.Node[];
  readonly passed?: PassedOnReference | undefined;
  readonly fix: (context: FixContext) => FixResult;
}

/** Finds uses of changed APIs in one parsed file and prepares the changes that are safe. */
export function transformSource(input: SourceInput, parsed: ParsedSource, rules: RuleIndex, project?: ProjectContext): SourceResult {
  const { sourceFile } = parsed;
  const resolver = new NodeApiResolver(parsed);
  // A helper that a fix added was reviewed with its rule, so only certain matches count in it.
  const passedOn: PassedOnUse[] = [];
  const hits = findHits(sourceFile, resolver, rules, project, (rule, namedIn, node) =>
    passedOn.push({ sourceRuleId: rule.id, namedIn, place: `${input.file}:${lineOf(sourceFile, node.getStart())}` }),
  ).filter(
    ({ pattern, nodes }) => pattern.certainty === "certain" || !nodes.every((node) => isInHelper(node, rules.helperNames)),
  );
  const context: FixContext = {
    resolver,
    sourceFile,
    fileName: input.file,
    rewrittenCalls: new Set(hits.flatMap((hit) => hit.nodes.flatMap((node) => [node, invocationOf(node) ?? node]))),
  };

  const accepted: CodeChange[] = [];
  const outcomes = hits.map((hit) => {
    const { fix } = hit.pattern;
    if (!fix) {
      return { hit, reason: hit.rule.guidance };
    }
    const result = hit.fix(context);
    if ("reason" in result) {
      return { hit, reason: `${result.reason} ${hit.rule.guidance}` };
    }
    // A built-in module that is no longer used goes, so that linters do not report it.
    const unused = unusedModuleImports(hit.nodes, result, resolver);
    const removals = [...(result.removals ?? []), ...unused];
    // Two rules can ask for the same change, for example two deprecations of one function.
    const key = JSON.stringify([result.edits, removals]);
    const same = accepted.find((item) => JSON.stringify([item.edits, item.removals]) === key);
    if (same) {
      return { hit, change: same };
    }
    const start = Math.min(...[...result.edits, ...(result.removals ?? []).map(({ whenEmpty }) => whenEmpty)].map((edit) => edit.start));
    const change: CodeChange = {
      id: `${hit.rule.id}:${input.file}:${start}:${input.hash}`,
      sourceRuleId: hit.rule.id,
      file: input.file,
      fileHash: input.hash,
      line: lineOf(sourceFile, hit.nodes[0]?.getStart() ?? start),
      title: hit.rule.title,
      edits: result.edits,
      removals,
      ...(result.additions?.length ? { additions: result.additions } : {}),
      risk: fix.risk,
      confidence: fix.confidence,
      availableSince: fix.availableSince,
      ...(fix.note === undefined ? {} : { note: fix.note }),
      fixKey: rules.fixKeyOf(hit.rule),
      ...(hit.passed
        ? { reliesOn: hit.passed.files.flatMap((file) => ({ file, hash: project?.hashOf(file) ?? "" })) }
        : {}),
    };
    if (!canCombine(input.text, [...accepted, change])) {
      return { hit, reason: `Another change edits the same code. ${hit.rule.guidance}` };
    }
    accepted.push(change);
    return { hit, change };
  });

  // The result must still parse. This guards against defects in rules and in this code.
  const valid =
    accepted.length === 0 || parseSource(input.file, applyChanges(input.text, accepted)).syntaxError === undefined;
  // A learned rule can have the change that a bundled rule for the same thing does not have.
  const isSolved = ({ rule }: Hit, node: ts.Node): boolean =>
    valid &&
    outcomes.some(
      ({ hit, change }) =>
        change &&
        hit.rule !== rule &&
        hit.nodes.includes(node) &&
        rule.appliesTo.every((reference) => hit.rule.appliesTo.includes(reference)),
    );
  const usages = outcomes.flatMap(({ hit, change, reason }) =>
    (change ? hit.nodes : hit.nodes.filter((node) => !isSolved(hit, node))).map((node): SourceUsage => {
      const { line, character } = sourceFile.getLineAndCharacterOfPosition(node.getStart());
      return {
        sourceRuleId: hit.rule.id,
        file: input.file,
        line: line + 1,
        column: character + 1,
        api: hit.api,
        certainty: hit.pattern.certainty,
        ...(change && valid
          ? { changeId: change.id }
          : { manualReason: reason ?? `The automatic result was not valid code. ${hit.rule.guidance}` }),
        ...(hit.passed?.files[0] === undefined ? {} : { through: hit.passed.files[0] }),
      };
    }),
  );
  return { usages, changes: valid ? accepted : [], ...(passedOn.length > 0 ? { passedOn } : {}) };
}

function isInHelper(node: ts.Node, names: ReadonlySet<string>): boolean {
  let current = node;
  while (current.parent && !ts.isSourceFile(current.parent)) {
    current = current.parent;
  }
  return ts.isFunctionDeclaration(current) && current.name !== undefined && names.has(current.name.text);
}

function canCombine(text: string, changes: readonly CodeChange[]): boolean {
  try {
    applyChanges(text, changes);
    return true;
  } catch (error) {
    if (error instanceof OverlappingEditsError) {
      return false;
    }
    throw error;
  }
}

function findHits(
  sourceFile: ts.SourceFile,
  resolver: NodeApiResolver,
  rules: RuleIndex,
  project: ProjectContext | undefined,
  reportPassedOn: (rule: SourceRule, namedIn: string, node: ts.Node) => void,
): Hit[] {
  const hits: Hit[] = [];
  const follow = (reference: ApiReference | undefined): FoundReference | undefined => {
    const passed = reference && project?.follow(reference);
    return reference && passed ? { ...reference, module: passed.module, path: passed.path, passed } : reference;
  };
  const report = (
    candidates: readonly SourceRule[],
    matches: (match: SourceMatch) => boolean,
    api: string,
    nodes: readonly ts.Node[],
    fix: (pattern: SourcePattern, context: FixContext) => FixResult,
    passed?: PassedOnReference,
  ): void => {
    for (const rule of candidates) {
      const pattern = rule.patterns.find((candidate) => matches(candidate.match));
      if (pattern?.match.kind === "member" && pattern.match.use === "any" && passed?.namedIn !== undefined) {
        // The file that exports it is reported. Once that is changed, nothing is left to do here.
        const { namedIn } = passed;
        nodes.forEach((node) => reportPassedOn(rule, namedIn, node));
      } else if (pattern) {
        hits.push({
          rule,
          pattern,
          api,
          nodes,
          passed,
          fix: (context) => passed && needsModule(pattern, passed) ? { reason: `It comes from ${passed.files[0]}, which does not have the replacement.` } : fix(pattern, context),
        });
      }
    }
  };

  const visitBinding = (binding: NamedBinding | ts.ExportSpecifier): void => {
    const reference = follow(resolver.resolveBinding(binding));
    if (!reference) {
      return;
    }
    const uses = ts.isExportSpecifier(binding) ? [] : (resolver.references.get(binding) ?? []);
    report(
      rules.member(reference),
      (match) => isMember(match, reference) && match.use === "any",
      apiName(reference),
      uses.length > 0 ? uses : [binding],
      ({ fix }, context) =>
        !fix || ts.isExportSpecifier(binding)
          ? { reason: "The API is exported again from this file." }
          : keepImport(binding, fixBinding(binding, fix.action, context), reference.passed),
      reference.passed,
    );
  };

  const visitExpression = (node: ts.Expression): void => {
    const reference = follow(resolver.resolve(node));
    if (!reference) {
      return;
    }
    const invocation = invocationOf(node);
    report(
      rules.member(reference),
      (match) => {
        if (!isMember(match, reference)) {
          return false;
        }
        if (match.use === "any") {
          // Named bindings are reported once with all uses, and variables where they are assigned.
          return !reference.binding && !reference.alias;
        }
        if (match.use === "assign") {
          const value = assignedValue(node);
          return value !== undefined && (!match.when || meetsValueCondition(value, match.when, resolver));
        }
        return (
          invocation !== undefined &&
          (match.use === "invoke" || ts.isCallExpression(invocation)) &&
          (!match.when || meetsCondition(invocation, match.when, resolver))
        );
      },
      apiName(reference),
      [node],
      ({ fix }, context) =>
        fix ? fixReference(node, fix.action, context) : { reason: "There is no automatic change." },
      reference.passed,
    );
  };

  const visitAssertion = (node: ts.Node, keyword: ts.Node): void => {
    const start = keyword.getStart();
    report(
      rules.named("import-assertion"),
      (match) => match.kind === "import-assertion",
      "import assertion",
      [node],
      () => ({ edits: [{ start, end: start + "assert".length, text: "with" }] }),
    );
  };

  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) {
      return;
    }
    if (ts.isBindingElement(node) || ts.isImportSpecifier(node)) {
      visitBinding(node);
    } else if (ts.isExportSpecifier(node)) {
      if (node.parent.parent.moduleSpecifier) {
        visitBinding(node);
      }
    } else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      visitExpression(node);
      // An object that is a known Node.js module cannot be the one that the rule is about.
      if (ts.isPropertyAccessExpression(node) && (resolver.resolve(node.expression)?.module ?? "global") === "global") {
        report(
          rules.named("property", node.name.text),
          (match) => match.kind === "property" && match.names.includes(node.name.text),
          `.${node.name.text}`,
          [node.name],
          ({ fix }) =>
            fix?.action.kind === "rename" || fix?.action.kind === "getter"
              ? fixProperty(node.name, fix.action)
              : { reason: "" },
        );
      }
    } else if (ts.isIdentifier(node) && isExpressionIdentifier(node)) {
      visitExpression(node);
    } else if (ts.isStringLiteralLike(node)) {
      if (isModuleSpecifier(node, resolver)) {
        report(
          rules.named("module", builtinName(node.text)),
          (match) => match.kind === "module" && match.names.includes(builtinName(node.text)),
          builtinName(node.text),
          [node],
          ({ fix }, context) =>
            fix?.action.kind === "module" ? fixModule(node, fix.action, context) : { reason: "" },
        );
        if (isFolderImport(node.text)) {
          report(rules.named("folder-import"), (match) => match.kind === "folder-import", node.text, [node], () => ({ reason: "" }));
        }
      }
      report(
        rules.named("string", node.text),
        (match) => match.kind === "string" && match.values.includes(node.text),
        node.text,
        [node],
        ({ fix }) =>
          fix?.action.kind === "rename"
            ? { edits: [{ start: node.getStart() + 1, end: node.getEnd() - 1, text: fix.action.to }] }
            : { reason: "" },
      );
    } else if (ts.isImportAttributes(node) && node.token === ts.SyntaxKind.AssertKeyword) {
      visitAssertion(node, node);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const option = assertOption(node);
      if (option) {
        visitAssertion(option, option);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return hits;
}

/** A new name exists in the Node.js module, but not in a file that exports single names. */
function needsModule({ fix }: SourcePattern, { namedIn }: PassedOnReference): boolean {
  return (
    namedIn !== undefined &&
    (fix?.action.kind === "rename" || (fix?.action.kind === "arguments" && fix.action.rename !== undefined))
  );
}

/**
 * `import util from "node:util"`, `import * as util from "util"` or `const util = require("util")`
 * whose use at `nodes` the change replaces. Together with the changes for the other uses, the
 * import is removed. Only built-in modules: loading a file of the project can have effects.
 */
function unusedModuleImports(nodes: readonly ts.Node[], result: Extract<FixResult, { edits: unknown }>, resolver: NodeApiResolver): BindingRemoval[] {
  const removals: BindingRemoval[] = [];
  const texts = [...result.edits, ...(result.additions ?? [])].map(({ text }) => text);
  for (const node of nodes) {
    let root: ts.Node = node;
    while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root) || ts.isParenthesizedExpression(root)) {
      root = root.expression;
    }
    if (!ts.isIdentifier(root) || !result.edits.some(({ start, end }) => start <= root.getStart() && root.getEnd() <= end)) {
      continue;
    }
    const declaration = resolver.declarationOf(root);
    const statement = declaration && moduleStatement(declaration, resolver);
    const reference = resolver.resolve(root);
    const uses = declaration && resolver.references.get(declaration);
    const name = root.text;
    if (!statement || !uses || !reference || reference.path.length > 0 || reference.module.startsWith(".") || texts.some((text) => new RegExp(`\b${name}\b`).test(text))) {
      continue;
    }
    removals.push({
      elements: uses.map((use) => ({ start: use.getStart(), end: use.getEnd() })),
      index: uses.indexOf(root),
      whenEmpty: { start: statement.getStart(), end: statement.getEnd() },
      onlyWhole: true,
    });
  }
  return removals;
}

/** The whole statement, if it declares nothing but the module object. */
function moduleStatement(declaration: ts.Declaration, resolver: NodeApiResolver): ts.Statement | undefined {
  if (ts.isImportClause(declaration)) {
    return declaration.name && !declaration.namedBindings && !declaration.isTypeOnly && ts.isImportDeclaration(declaration.parent) ? declaration.parent : undefined;
  }
  if (ts.isNamespaceImport(declaration)) {
    const statement = declaration.parent.parent;
    return declaration.parent.name || !ts.isImportDeclaration(statement) ? undefined : statement;
  }
  if (ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name) && declaration.initializer) {
    const initializer = unwrap(declaration.initializer);
    const list = declaration.parent;
    const statement = list.parent;
    return ts.isCallExpression(initializer) &&
      resolver.isRequire(initializer) &&
      ts.isVariableDeclarationList(list) &&
      list.declarations.length === 1 &&
      ts.isVariableStatement(statement) &&
      !statement.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword)
      ? statement
      : undefined;
  }
  return undefined;
}

/** Loading a file of the project can have effects, so the import stays even if no name is left in it. */
function keepImport(binding: NamedBinding, result: FixResult, passed: PassedOnReference | undefined): FixResult {
  if (!passed || "reason" in result || !result.removals) {
    return result;
  }
  const names = binding.parent;
  return {
    ...result,
    removals: result.removals.map((removal) => ({ ...removal, whenEmpty: { start: names.getStart() + 1, end: names.getEnd() - 1 } })),
  };
}

/** The name `assert` in `import(file, { assert: ... })`. It has no effect next to `with`. */
function assertOption({ arguments: [, options] }: ts.CallExpression): ts.Identifier | undefined {
  if (!options || !ts.isObjectLiteralExpression(options)) {
    return undefined;
  }
  const names = options.properties.flatMap((property) =>
    ts.isPropertyAssignment(property) && ts.isIdentifier(property.name) ? [property.name] : [],
  );
  return names.some((name) => name.text === "with") ? undefined : names.find((name) => name.text === "assert");
}

/** The value in `node = value`. Compound assignments such as `+=` keep a number a number. */
function assignedValue(node: ts.Node): ts.Expression | undefined {
  const target = outermost(node);
  const { parent } = target;
  return ts.isBinaryExpression(parent) && parent.left === target && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ? parent.right
    : undefined;
}

function isMember(match: SourceMatch, reference: ApiReference): match is Extract<SourceMatch, { kind: "member" }> {
  return match.kind === "member" && match.module === reference.module && match.names.includes(reference.path.join("."));
}

function isExpressionIdentifier(node: ts.Identifier): boolean {
  return (!isName(node) || ts.isShorthandPropertyAssignment(node.parent)) && !isInType(node);
}

function isModuleSpecifier(node: ts.StringLiteralLike, resolver: NodeApiResolver): boolean {
  const { parent } = node;
  return (
    ts.isImportDeclaration(parent) ||
    ts.isExportDeclaration(parent) ||
    ts.isExternalModuleReference(parent) ||
    (ts.isCallExpression(parent) &&
      parent.arguments[0] === node &&
      (parent.expression.kind === ts.SyntaxKind.ImportKeyword || resolver.isRequire(parent)))
  );
}

function apiName({ module, path }: ApiReference): string {
  return module === "global" || (module === "buffer" && path[0] === "Buffer") ? path.join(".") : [module, ...path].join(".");
}
