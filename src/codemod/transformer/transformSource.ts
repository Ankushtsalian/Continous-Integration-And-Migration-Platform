import ts from "typescript";
import type { CodeChange, SourceUsage } from "../../models/sourceAnalysis";
import type { SourceMatch, SourcePattern, SourceRule } from "../../models/sourceRule";
import { applyChanges, OverlappingEditsError } from "../generator/textEdits";
import {
  builtinName,
  isName,
  NodeApiResolver,
  type ApiReference,
  type NamedBinding,
} from "../parser/nodeApiResolver";
import { lineOf, parseSource, type ParsedSource } from "../parser/sourceParser";
import { invocationOf, meetsCondition } from "./callConditions";
import { fixBinding, fixModule, fixReference, isInType, type FixContext, type FixResult } from "./createFix";

export interface SourceInput {
  readonly file: string;
  readonly text: string;
  readonly hash: string;
}

export interface SourceResult {
  readonly usages: readonly SourceUsage[];
  readonly changes: readonly CodeChange[];
}

/** A place, or a name with all its places, that one pattern matched. */
interface Hit {
  readonly rule: SourceRule;
  readonly pattern: SourcePattern;
  readonly api: string;
  readonly nodes: readonly ts.Node[];
  readonly fix: (context: FixContext) => FixResult;
}

/** Finds uses of changed APIs in one parsed file and prepares the changes that are safe. */
export function transformSource(input: SourceInput, parsed: ParsedSource, rules: readonly SourceRule[]): SourceResult {
  const { sourceFile } = parsed;
  const resolver = new NodeApiResolver(parsed);
  const hits = findHits(sourceFile, resolver, rules);
  const context: FixContext = {
    resolver,
    sourceFile,
    rewrittenCalls: new Set(hits.flatMap((hit) => hit.nodes.flatMap((node) => [node, invocationOf(node) ?? node]))),
  };

  const accepted: CodeChange[] = [];
  const outcomes = hits.map((hit) => {
    const { fix } = hit.pattern;
    if (!fix || hit.pattern.certainty === "possible") {
      return { hit, reason: hit.rule.guidance };
    }
    const result = hit.fix(context);
    if ("reason" in result) {
      return { hit, reason: `${result.reason} ${hit.rule.guidance}` };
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
      removals: result.removals ?? [],
      risk: fix.risk,
      confidence: fix.confidence,
      availableSince: fix.availableSince,
      ...(fix.note === undefined ? {} : { note: fix.note }),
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
  const usages = outcomes.flatMap(({ hit, change, reason }) =>
    hit.nodes.map((node): SourceUsage => {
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
      };
    }),
  );
  return { usages, changes: valid ? accepted : [] };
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

function findHits(sourceFile: ts.SourceFile, resolver: NodeApiResolver, rules: readonly SourceRule[]): Hit[] {
  const hits: Hit[] = [];
  const report = (
    matches: (match: SourceMatch) => boolean,
    api: string,
    nodes: readonly ts.Node[],
    fix: (pattern: SourcePattern, context: FixContext) => FixResult,
  ): void => {
    for (const rule of rules) {
      const pattern = rule.patterns.find((candidate) => matches(candidate.match));
      if (pattern) {
        hits.push({ rule, pattern, api, nodes, fix: (context) => fix(pattern, context) });
      }
    }
  };

  const visitBinding = (binding: NamedBinding | ts.ExportSpecifier): void => {
    const reference = resolver.resolveBinding(binding);
    if (!reference) {
      return;
    }
    const uses = ts.isExportSpecifier(binding) ? [] : (resolver.references.get(binding) ?? []);
    report(
      (match) => isMember(match, reference) && match.use === "any",
      apiName(reference),
      uses.length > 0 ? uses : [binding],
      ({ fix }, context) =>
        !fix || ts.isExportSpecifier(binding)
          ? { reason: "The API is exported again from this file." }
          : fixBinding(binding, fix.action, context),
    );
  };

  const visitExpression = (node: ts.Expression): void => {
    const reference = resolver.resolve(node);
    if (!reference) {
      return;
    }
    const invocation = invocationOf(node);
    report(
      (match) => {
        if (!isMember(match, reference)) {
          return false;
        }
        if (match.use === "any") {
          // Named bindings are reported once with all uses, and variables where they are assigned.
          return !reference.binding && !reference.alias;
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
          (match) => match.kind === "property" && match.names.includes(node.name.text),
          `.${node.name.text}`,
          [node.name],
          () => ({ reason: "" }),
        );
      }
    } else if (ts.isIdentifier(node) && isExpressionIdentifier(node)) {
      visitExpression(node);
    } else if (ts.isStringLiteralLike(node)) {
      if (isModuleSpecifier(node, resolver)) {
        report(
          (match) => match.kind === "module" && match.names.includes(builtinName(node.text)),
          builtinName(node.text),
          [node],
          ({ fix }, context) =>
            fix?.action.kind === "module" ? fixModule(node, fix.action, context) : { reason: "" },
        );
      }
      report(
        (match) => match.kind === "string" && match.values.includes(node.text),
        node.text,
        [node],
        () => ({ reason: "" }),
      );
    } else if (ts.isImportAttributes(node) && node.token === ts.SyntaxKind.AssertKeyword) {
      report(
        (match) => match.kind === "import-assertion",
        "import assertion",
        [node],
        () => ({ edits: [{ start: node.getStart(), end: node.getStart() + "assert".length, text: "with" }] }),
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return hits;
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
