import path from "node:path";
import * as vscode from "vscode";
import { combineChanges } from "../../codemod/generator/textEdits";
import type { Logger, SourceAnalyzer } from "../../core/contracts";
import { createHints, type EditorHint } from "../../core/live-analysis/editorHints";
import type { MigrationSession } from "../../core/migration-orchestrator/MigrationSession";
import type { CodeChange } from "../../models/sourceAnalysis";
import type { SourceRule } from "../../models/sourceRule";

const LANGUAGES = ["javascript", "javascriptreact", "typescript", "typescriptreact"];
const DELAY_MS = 400;
/** The limit of the project analysis. */
const MAX_LENGTH = 1_000_000;
const FIX_ALL = vscode.CodeActionKind.SourceFixAll.append("cimp");
const SEVERITY = {
  breaking: vscode.DiagnosticSeverity.Warning,
  warning: vscode.DiagnosticSeverity.Information,
  info: vscode.DiagnosticSeverity.Hint,
} as const;

export interface LiveRules {
  readonly analyzer: Pick<SourceAnalyzer, "analyzeText">;
  readonly sourceRulesFor: (ruleId: string) => readonly SourceRule[];
}

interface DocumentHints {
  readonly version: number;
  readonly hints: readonly EditorHint[];
}

/**
 * Marks outdated code while the developer types, and offers the same changes as the
 * dashboard as Quick Fixes. A Quick Fix edits the open editor, so it can be undone
 * there, and the file changes on disk only when the developer saves it.
 */
export class MigrationAssistant implements vscode.CodeActionProvider, vscode.Disposable {
  private readonly diagnostics = vscode.languages.createDiagnosticCollection("cimp");
  private readonly known = new Map<string, DocumentHints>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly subscriptions: readonly vscode.Disposable[];

  public constructor(
    private readonly session: MigrationSession,
    private readonly rules: () => LiveRules,
    private readonly logger: Logger,
  ) {
    this.subscriptions = [
      this.diagnostics,
      vscode.languages.registerCodeActionsProvider(
        LANGUAGES.map((language) => ({ language, scheme: "file" })),
        this,
        { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix, FIX_ALL] },
      ),
      vscode.workspace.onDidOpenTextDocument((document) => this.schedule(document)),
      vscode.workspace.onDidChangeTextDocument(({ document }) => this.schedule(document)),
      vscode.workspace.onDidCloseTextDocument((document) => this.forget(document.uri)),
      // A new plan can make other code outdated.
      session.onDidChange(() => {
        this.known.clear();
        vscode.workspace.textDocuments.forEach((document) => this.schedule(document));
      }),
    ];
  }

  public dispose(): void {
    this.timers.forEach((timer) => clearTimeout(timer));
    this.timers.clear();
    this.subscriptions.forEach((item) => item.dispose());
  }

  public async provideCodeActions(
    document: vscode.TextDocument,
    range: vscode.Range,
    context: vscode.CodeActionContext,
  ): Promise<vscode.CodeAction[]> {
    const hints = await this.update(document);
    const changes = uniqueChanges(hints);
    if (context.only && !context.only.contains(vscode.CodeActionKind.QuickFix)) {
      // This can run on every save, so it leaves out what a person has to check.
      const safe = changes.filter((change) => change.risk !== "high");
      return context.only.contains(FIX_ALL) && safe.length > 0
        ? [createAction("Update outdated Node.js code", FIX_ALL, document, safe)]
        : [];
    }
    const here = hints.filter((hint) => hint.change && rangeOf(document, hint).intersection(range));
    const actions = uniqueChanges(here).map((change) => {
      const action = createAction(
        `CIMP: ${change.title}${change.risk === "high" ? " (check the result)" : ""}`,
        vscode.CodeActionKind.QuickFix,
        document,
        [change],
      );
      action.isPreferred = change.risk !== "high";
      const marked = new Set(here.filter((hint) => hint.change === change).map((hint) => hint.usage.line));
      action.diagnostics = context.diagnostics.filter(
        (item) => item.source === "CIMP" && marked.has(item.range.start.line + 1),
      );
      return action;
    });
    if (actions.length > 0 && changes.length > 1) {
      actions.push(
        createAction(
          `CIMP: Update all ${changes.length} outdated places in this file`,
          vscode.CodeActionKind.QuickFix,
          document,
          changes,
        ),
      );
    }
    // What has no automatic change can be handed over.
    const manual = hints.filter((hint) => !hint.change && rangeOf(document, hint).intersection(range));
    for (const { ruleId, usage } of new Map(manual.map((hint) => [hint.ruleId, hint])).values()) {
      const title = `CIMP: Fix ${usage.api} with Claude`;
      const action = new vscode.CodeAction(title, vscode.CodeActionKind.QuickFix);
      action.command = { command: "cimp.fixWithClaude", title, arguments: [{ ruleId }] };
      actions.push(action);
    }
    return actions;
  }

  private schedule(document: vscode.TextDocument): void {
    if (document.uri.scheme !== "file" || !LANGUAGES.includes(document.languageId)) {
      return;
    }
    const key = document.uri.toString();
    clearTimeout(this.timers.get(key));
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key);
        void this.update(document);
      }, DELAY_MS),
    );
  }

  private forget(uri: vscode.Uri): void {
    const key = uri.toString();
    clearTimeout(this.timers.get(key));
    this.timers.delete(key);
    this.known.delete(key);
    this.diagnostics.delete(uri);
  }

  /** The hints for exactly the current text. Empty while the text cannot be parsed. */
  private async update(document: vscode.TextDocument): Promise<readonly EditorHint[]> {
    const key = document.uri.toString();
    const { version } = document;
    const { state } = this.session;
    const known = this.known.get(key);
    if (known?.version === version) {
      return known.hints;
    }
    const file = state && path.relative(state.workspaceRoot, document.uri.fsPath).replaceAll(path.sep, "/");
    const text = document.getText();
    if (
      !state ||
      file === undefined ||
      state.planning.status !== "ready" ||
      // Only files that the project analysis reads as well. This leaves out other folders and secret files.
      !state.metadata.files.sourceFiles.includes(file) ||
      text.length > MAX_LENGTH
    ) {
      this.diagnostics.delete(document.uri);
      return [];
    }
    const { analyzer, sourceRulesFor } = this.rules();
    try {
      const analysis = await analyzer.analyzeText(file, text);
      if (!analysis || document.isClosed || document.version !== version || this.session.state !== state) {
        return [];
      }
      const hints = createHints(this.session.assess(analysis), state.planning.plans[state.planning.selected], sourceRulesFor);
      this.known.set(key, { version, hints });
      this.diagnostics.set(
        document.uri,
        hints.map((hint) => createDiagnostic(document, hint)),
      );
      return hints;
    } catch (error) {
      this.logger.log("error", "An open file could not be checked", {
        file,
        error: error instanceof Error ? error.name : "unknown error",
      });
      return [];
    }
  }
}

function createDiagnostic(document: vscode.TextDocument, hint: EditorHint): vscode.Diagnostic {
  const severity = hint.usage.certainty === "possible" ? vscode.DiagnosticSeverity.Information : SEVERITY[hint.severity];
  const diagnostic = new vscode.Diagnostic(rangeOf(document, hint), hint.message, severity);
  diagnostic.source = "CIMP";
  diagnostic.code = hint.ruleId;
  return diagnostic;
}

/** From the start of the use to the end of its last name, such as `util.isArray`. */
function rangeOf(document: vscode.TextDocument, { usage }: EditorHint): vscode.Range {
  const start = new vscode.Position(usage.line - 1, usage.column - 1);
  const rest = document.lineAt(start.line).text.slice(start.character);
  const length = /^(?:["'`][^"'`]*["'`]|[\w$]+(?:\.[\w$]+)*)/.exec(rest)?.[0].length ?? 1;
  return new vscode.Range(start, start.translate(0, length));
}

function uniqueChanges(hints: readonly EditorHint[]): CodeChange[] {
  return [...new Set(hints.flatMap((hint) => hint.change ?? []))];
}

function createAction(
  title: string,
  kind: vscode.CodeActionKind,
  document: vscode.TextDocument,
  changes: readonly CodeChange[],
): vscode.CodeAction {
  const action = new vscode.CodeAction(title, kind);
  action.edit = new vscode.WorkspaceEdit();
  action.edit.set(
    document.uri,
    combineChanges(document.getText(), changes).map(({ start, end, text }) =>
      vscode.TextEdit.replace(new vscode.Range(document.positionAt(start), document.positionAt(end)), text),
    ),
  );
  return action;
}
