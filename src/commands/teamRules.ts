import path from "node:path";
import * as vscode from "vscode";
import type { Logger } from "../core/contracts";
import { findShareable, type TeamMemory } from "../rules/imported/compareWithTeam";
import type { KnowledgeBase } from "../rules/imported/KnowledgeBase";
import { learnedPackId } from "../rules/imported/lessons";
import { syncWithTeam, type SyncOutcome, type SyncResult } from "../rules/imported/syncWithTeam";
import { hashDocument, TeamFolder } from "../rules/imported/TeamFolder";
import { errorCode } from "../utils/guards";
import type { RuleUser } from "./rulePacks";

const SETTING = "teamRulesFolder";
const MEMORY = "cimp.teamRules";
/** Changes come in bursts, for example while OneDrive downloads several files. */
const DELAY = 2_000;
/** In case the folder watcher misses a change, as it can on network drives. */
const INTERVAL = 5 * 60_000;
const NOT_AVAILABLE =
  "The team folder cannot be opened. Check that it is synchronized, or select it again. Rules that you already use keep working.";

interface StoredMemory extends TeamMemory {
  /** Another folder can be another team, so nothing is known about it. */
  readonly folder: string;
}

/**
 * Keeps the rule packs of this computer and the team folder the same, in both directions,
 * whenever either side changes. A program such as OneDrive synchronizes the folder: CIMP
 * itself uses no network. Every pack from the folder is checked like an imported one.
 */
export class TeamRules implements vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  private readonly disposables: vscode.Disposable[];
  private watcher: vscode.Disposable | undefined;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<unknown> = Promise.resolve();
  private syncing = false;
  private announced = "";

  public readonly onDidChange = this.changed.event;

  public constructor(
    private readonly knowledge: KnowledgeBase,
    private readonly user: RuleUser,
    private readonly memento: vscode.Memento,
    private readonly logger: Logger,
  ) {
    const interval = setInterval(() => this.schedule(), INTERVAL);
    this.disposables = [
      this.changed,
      { dispose: () => clearInterval(interval) },
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration(`cimp.${SETTING}`)) {
          this.watch();
          this.changed.fire();
          this.schedule();
        }
      }),
      // What changes here goes to the team, unless the synchronization itself made the change.
      knowledge.onDidChange(() => {
        if (!this.syncing) {
          this.schedule();
        }
      }),
    ];
    this.watch();
  }

  public get folder(): string | undefined {
    const value = vscode.workspace.getConfiguration("cimp").get<unknown>(SETTING);
    return typeof value === "string" && path.isAbsolute(value.trim()) ? path.normalize(value.trim()) : undefined;
  }

  public dispose(): void {
    clearTimeout(this.timer);
    this.watcher?.dispose();
    this.disposables.forEach((item) => item.dispose());
  }

  /** `input` can be the path instead of the dialog. */
  public async selectFolder(input: unknown): Promise<void> {
    const folder =
      typeof input === "string"
        ? input
        : (
            await vscode.window.showOpenDialog({
              title: "Select the Team Rules Folder",
              openLabel: "Use This Folder",
              canSelectFiles: false,
              canSelectFolders: true,
              ...(this.folder === undefined ? {} : { defaultUri: vscode.Uri.file(this.folder) }),
            })
          )?.[0]?.fsPath;
    if (folder === undefined) {
      return;
    }
    await this.attempt("The team folder was not saved.", async () => {
      await vscode.workspace.getConfiguration("cimp").update(SETTING, folder, vscode.ConfigurationTarget.Global);
      this.logger.log("info", "Team rules folder selected");
      this.watch();
      const result = await this.sync();
      if (!result) {
        void vscode.window.showWarningMessage("The team folder cannot be opened. Select an existing folder with its full path.");
      } else {
        void vscode.window.showInformationMessage(
          `The team folder is ready. CIMP keeps your rules and the team's the same from now on${describe(result, ": ")}.`,
        );
      }
    });
  }

  /** Runs one synchronization after the last of several changes. */
  public schedule(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.sync(), DELAY);
  }

  /** Synchronizes now, one run at a time. Undefined if there is no readable folder. */
  public sync(): Promise<SyncResult | undefined> {
    const next = this.running.then(() => this.syncNow());
    this.running = next.catch(() => undefined);
    return next.catch((error: unknown) => {
      this.logger.log("error", "The team rules were not synchronized", { reason: error instanceof Error ? error.message : "unknown error" });
      if (["EACCES", "EPERM", "EROFS"].includes(errorCode(error))) {
        this.warnOnce(["CIMP may only read the team folder, so your rules were not put into it."]);
      }
      return undefined;
    });
  }

  /** For the commands Share Rules with Team and Get Team Rules: synchronizes and says what happened. */
  public async syncAndReport(): Promise<void> {
    if (this.folder === undefined) {
      const choice = await vscode.window.showInformationMessage(
        "Select a folder that your team shares, for example in OneDrive or SharePoint.",
        "Select Folder",
      );
      if (choice) {
        await this.selectFolder(undefined);
      }
      return;
    }
    const result = await this.sync();
    if (!result) {
      void vscode.window.showErrorMessage(NOT_AVAILABLE);
    } else {
      void vscode.window.showInformationMessage(
        total(result) === 0 ? "Your rules and the rules of your team are the same." : `Synchronized with your team${describe(result, ": ")}.`,
      );
    }
  }

  /**
   * Puts the given packs into the team folder now, for fixes that were just learned.
   * Throws if the folder cannot be written, so that the caller can say so.
   */
  public async publish(packIds: readonly string[]): Promise<void> {
    const folder = this.folder;
    if (folder === undefined || packIds.length === 0) {
      return;
    }
    const team = new TeamFolder(folder);
    const content = await team.read();
    if (!content) {
      throw new Error("The team folder cannot be opened.");
    }
    const wanted = new Set(packIds);
    const candidates = findShareable(content, this.knowledge.imported).filter(({ item }) => wanted.has(item.id));
    for (const { item, replaces } of candidates) {
      // The same fix under its name from before 0.17.3 is replaced, so the folder has it once.
      const older = content.files.filter(({ id }) => id !== item.id && learnedPackId(id) === item.id);
      await team.write(item.id, item.document, [...replaces, ...older]);
      const { known, declined } = this.memory();
      await this.remember({ known: { ...known, [item.id]: hashDocument(item.document) }, declined });
    }
    if (candidates.length > 0) {
      this.logger.log("info", "Learned fixes put into the team folder", { packs: candidates.length });
    }
  }

  private async syncNow(): Promise<SyncResult | undefined> {
    const folder = this.folder;
    if (folder === undefined) {
      return undefined;
    }
    const memory = this.memory();
    this.syncing = true;
    let outcome: SyncOutcome | undefined;
    try {
      // Rules must not change while CIMP changes files. A later run takes them over.
      outcome = await syncWithTeam(new TeamFolder(folder), this.knowledge, memory, this.isIdle());
    } finally {
      this.syncing = false;
    }
    if (!outcome) {
      this.logger.log("warn", "The team rules folder cannot be read");
      return undefined;
    }
    const { result, problems } = outcome;
    await this.remember(outcome.memory);
    if (total(result) > 0) {
      this.logger.log("info", "Team rules synchronized", { ...result });
      this.changed.fire();
    }
    if (result.received + result.removedHere > 0) {
      await this.user.useChangedRules();
      void vscode.window.showInformationMessage(`CIMP took over rules from your team folder${describe(result, ": ")}.`);
    }
    this.warnOnce(problems);
    return result;
  }

  private isIdle(): boolean {
    try {
      this.user.requireIdle();
      return true;
    } catch {
      this.schedule();
      return false;
    }
  }

  /** The folder is outside the workspace, so it needs a watcher of its own. */
  private watch(): void {
    this.watcher?.dispose();
    this.watcher = undefined;
    const { folder } = this;
    if (folder !== undefined) {
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(folder), "*.json"));
      const events = [watcher.onDidCreate, watcher.onDidChange, watcher.onDidDelete].map((event) => event(() => this.schedule()));
      this.watcher = { dispose: () => [...events, watcher].forEach((item) => item.dispose()) };
    }
  }

  private warnOnce(problems: readonly string[]): void {
    const key = problems.join("\n");
    if (key === this.announced) {
      return;
    }
    this.announced = key;
    if (problems.length > 0) {
      this.logger.log("warn", "Team rules that CIMP cannot use", { problems: key });
      void vscode.window.showWarningMessage(
        `CIMP cannot use these team rules. ${problems.slice(0, 3).join(" ")}${problems.length > 3 ? ` And ${problems.length - 3} more.` : ""}`,
      );
    }
  }

  private memory(): TeamMemory {
    const stored = this.memento.get<StoredMemory>(MEMORY);
    return stored && stored.folder === this.folder
      ? { known: stored.known, declined: stored.declined }
      : { known: {}, declined: [] };
  }

  private async remember({ known, declined }: TeamMemory): Promise<void> {
    const { folder } = this;
    if (folder !== undefined) {
      await this.memento.update(MEMORY, { folder, known, declined } satisfies StoredMemory);
    }
  }

  private async attempt(failure: string, operation: () => Promise<void>): Promise<void> {
    try {
      await operation();
    } catch (error) {
      const reason = error instanceof Error ? error.message : "unknown error";
      this.logger.log("error", failure, { reason });
      void vscode.window.showErrorMessage(
        `${failure} ${["EACCES", "EPERM", "EROFS"].includes(errorCode(error)) ? "You may only have permission to view the team folder." : reason}`,
      );
    }
  }
}

function total({ received, shared, removedHere, removedThere }: SyncResult): number {
  return received + shared + removedHere + removedThere;
}

function describe({ received, shared, removedHere, removedThere }: SyncResult, prefix: string): string {
  const parts = [
    { count: received, word: "received" },
    { count: shared, word: "shared" },
    { count: removedHere, word: "removed here because the team removed them" },
    { count: removedThere, word: "removed from the team folder" },
  ].flatMap(({ count, word }) => (count > 0 ? `${plural(count)} ${word}` : []));
  return parts.length === 0 ? "" : `${prefix}${parts.join(", ")}`;
}

function plural(rules: number): string {
  return rules === 1 ? "1 rule" : `${rules} rules`;
}
