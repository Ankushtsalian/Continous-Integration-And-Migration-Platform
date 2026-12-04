import * as vscode from "vscode";
import type { Logger } from "../core/contracts";
import { LEARNED_FILE, readIfPresent, TASK_FOLDER } from "../core/handoff/answers";
import type { MigrationSession } from "../core/migration-orchestrator/MigrationSession";
import { WorkspaceReader } from "../core/workspace/WorkspaceReader";
import type { KnowledgeBase, LearnedLesson } from "../rules/imported/KnowledgeBase";
import { hashText } from "../utils/hash";
import type { RuleUser } from "./rulePacks";

/** The version of the file that was saved, so that fixes that the developer removes do not come back. */
const SETTLED = "cimp.learnedAnswered";
/** Set in a workspace when the developer hands work over, after agreeing that CIMP keeps the fixes. */
export const KEEP_FIXES = "cimp.keepLearnedFixes";
const DELAY = 1_000;
const MAX_LISTED = 12;

type Found = Awaited<ReturnType<KnowledgeBase["learn"]>> & { readonly version: string };

/**
 * Keeps the fixes that Claude Code wrote down. It does so by itself for work that the
 * developer handed over from this workspace. Anything else, such as a file that came
 * with a project, waits until the developer reviews it.
 */
export class LessonKeeper implements vscode.Disposable {
  private readonly disposables: vscode.Disposable[] = [];
  private readonly changed = new vscode.EventEmitter<void>();
  private timer: NodeJS.Timeout | undefined;
  private analysis: unknown;
  private running: Promise<void> = Promise.resolve();
  private announced: string | undefined;
  private count = 0;

  public readonly onDidChange = this.changed.event;

  public constructor(
    private readonly session: MigrationSession,
    private readonly knowledge: KnowledgeBase,
    private readonly user: RuleUser,
    private readonly memory: vscode.Memento,
    private readonly logger: Logger,
  ) {
    const watcher = vscode.workspace.createFileSystemWatcher(`**/${TASK_FOLDER}/${LEARNED_FILE}`, false, false, true);
    this.disposables.push(
      this.changed,
      watcher,
      watcher.onDidCreate(() => this.schedule()),
      watcher.onDidChange(() => this.schedule()),
      session.onDidChange((state) => {
        if (state && state.sourceCode !== this.analysis) {
          this.analysis = state.sourceCode;
          this.schedule();
        }
      }),
    );
  }

  /** Fixes that wait for a review. */
  public get waiting(): number {
    return this.count;
  }

  public dispose(): void {
    clearTimeout(this.timer);
    this.disposables.forEach((item) => item.dispose());
  }

  /** Saves what may be saved without a question. Never waits for the developer. */
  public update(): Promise<void> {
    return this.inTurn(async (root) => {
      const found = await this.find(root);
      if (!found?.selection || this.memory.get(SETTLED) === found.version) {
        this.setWaiting(0);
        return;
      }
      if (this.memory.get(KEEP_FIXES) === true) {
        await this.save(found);
        return;
      }
      this.setWaiting(found.lessons.length);
      if (this.announced !== found.version) {
        this.announced = found.version;
        // Not awaited: a message that nobody answers stays open for ever.
        void vscode.window
          .showInformationMessage(
            `Claude wrote down ${plural(found.lessons)} that CIMP can reuse in every project.`,
            "Review and Save",
          )
          .then((choice) => (choice === undefined ? undefined : this.review()));
      }
    });
  }

  /** Shows the new fixes and asks. The developer started it, so there is always an answer. */
  public async review(): Promise<void> {
    if (!this.session.state || !vscode.workspace.isTrusted) {
      void vscode.window.showInformationMessage("Analyze a trusted workspace first.");
      return;
    }
    await this.inTurn(async (root) => {
      const found = await this.find(root);
      if (!found?.selection) {
        void vscode.window.showInformationMessage(
          !found
            ? "Claude has not written down any fixes in this project."
            : found.problems.length > 0
              ? `No new fix can be used. ${found.problems.map(({ lesson, reason }) => `${lesson}: ${reason}`).join(" ")}`
              : "CIMP already knows all fixes of this project.",
        );
        return;
      }
      const choice = await vscode.window.showInformationMessage(
        `Save ${plural(found.lessons)} in CIMP?`,
        { modal: true, detail: describe(found.lessons) },
        "Save",
        "Show File",
      );
      if (choice === "Show File") {
        await vscode.window.showTextDocument(vscode.Uri.joinPath(vscode.Uri.file(root), TASK_FOLDER, LEARNED_FILE));
      }
      if (choice === "Save") {
        await this.save(found);
      }
    });
  }

  private schedule(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.update(), DELAY);
  }

  /** One after the other, because each one reads and changes the rules. */
  private inTurn(operation: (root: string) => Promise<void>): Promise<void> {
    this.running = this.running.then(async () => {
      const root = this.session.state?.workspaceRoot;
      if (root === undefined || !vscode.workspace.isTrusted) {
        return;
      }
      try {
        await operation(root);
      } catch (error) {
        const reason = error instanceof Error ? error.message : "unknown error";
        this.logger.log("error", "The learned fixes were not saved", { reason });
        void vscode.window.showErrorMessage(`The learned fixes were not saved. ${reason}`);
      }
    });
    return this.running;
  }

  private async find(root: string): Promise<Found | undefined> {
    const content = await readIfPresent(await WorkspaceReader.open(root), LEARNED_FILE);
    return content === undefined ? undefined : { ...(await this.knowledge.learn(content)), version: hashText(content) };
  }

  private async save({ selection, lessons, version }: Found): Promise<void> {
    if (!selection) {
      return;
    }
    this.user.requireIdle();
    await this.knowledge.install(selection);
    await this.memory.update(SETTLED, version);
    this.setWaiting(0);
    this.logger.log("info", "Learned fixes saved", { fixes: lessons.length });
    await this.user.useChangedRules();
    void vscode.window
      .showInformationMessage(
        `CIMP saved ${plural(lessons)} from Claude for every project. From now on, Auto-fix and the task lists use them.`,
        "Open Dashboard",
      )
      .then((choice) => (choice === undefined ? undefined : vscode.commands.executeCommand("cimp.openDashboard")));
  }

  private setWaiting(count: number): void {
    if (count !== this.count) {
      this.count = count;
      this.changed.fire();
    }
  }
}

const KINDS = {
  fix: "automatic fix",
  search: "found automatically",
  solution: "known solution for Claude",
} as const;

function plural(lessons: readonly LearnedLesson[]): string {
  return lessons.length === 1 ? "1 fix" : `${lessons.length} fixes`;
}

function describe(lessons: readonly LearnedLesson[]): string {
  return [
    ...lessons.slice(0, MAX_LISTED).map(({ ruleId, solution, kind }) => `${ruleId} (${KINDS[kind]}): ${solution}`),
    ...(lessons.length > MAX_LISTED ? [`and ${lessons.length - MAX_LISTED} more`] : []),
    "",
    "CIMP tested the automatic fixes on their examples, but not the known solutions. Some of them can add a function to your code, which Show File lets you read. Automatic fixes count as high risk, so Auto-fix names them before it changes anything. You can remove them with CIMP: Remove Rule Pack.",
  ].join("\n");
}
