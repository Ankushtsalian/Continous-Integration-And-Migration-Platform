import ts from "typescript";
import type { BindingRemoval, TextEdit } from "../../models/sourceAnalysis";
import type { SourceFixAction } from "../../models/sourceRule";
import type { NodeApiResolver } from "../parser/nodeApiResolver";
import type { Invocation } from "./callConditions";

export interface FixContext {
  readonly resolver: NodeApiResolver;
  readonly sourceFile: ts.SourceFile;
  /** The extension decides whether a file can be CommonJS. The parser does not see the real name. */
  readonly fileName: string;
  /** Calls that another change may rewrite. */
  readonly rewrittenCalls: ReadonlySet<ts.Node>;
}

export type FixResult =
  | { readonly edits: readonly TextEdit[]; readonly removals?: readonly BindingRemoval[]; readonly additions?: readonly TextEdit[] }
  | { readonly reason: string };

export type Action<K extends SourceFixAction["kind"]> = Extract<SourceFixAction, { kind: K }>;

export function obstacleIn(invocation: Invocation): string | undefined {
  if (isOptionalChain(invocation)) {
    return "The call uses optional chaining.";
  }
  if (invocation.typeArguments?.length) {
    return "The call has type arguments.";
  }
  return invocation.arguments?.some(ts.isSpreadElement) ? "The call uses spread arguments." : undefined;
}

export function isOptionalChain(node: ts.Node): boolean {
  return (node.flags & ts.NodeFlags.OptionalChain) !== 0;
}

/** These spans hold a callee and punctuation, in which `//` can only be a comment. */
export function hasComment(span: { start: number; end: number }, node: ts.Node): boolean {
  const text = node.getSourceFile().text.slice(span.start, span.end);
  return /\/[/*]/.test(text);
}

/** Templates are written with single quotes. Follow the file's own style. */
export function matchQuotes(template: string, sourceFile: ts.SourceFile): string {
  const doubles = sourceFile.text.split('"').length;
  const singles = sourceFile.text.split("'").length;
  return doubles > singles ? template.replaceAll("'", '"') : template;
}
