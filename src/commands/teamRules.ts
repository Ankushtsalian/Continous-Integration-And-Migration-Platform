import path from "node:path";
import * as vscode from "vscode";
import type { Logger } from "../core/contracts";
import { isWithin } from "../core/workspace/WorkspaceReader";
import { findShareable, type TeamMemory } from "../rules/imported/compareWithTeam";
import type { KnowledgeBase } from "../rules/imported/KnowledgeBase";
import { findOneDrive, parseTeamLink, resolveTeamLink, systemOneDriveEnvironment } from "../rules/imported/oneDriveFolders";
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
/** Coming back to VS Code synchronizes, but not more often than this. */
const FOCUS_PAUSE = 30_000;
const NOT_AVAILABLE =
  "The team folder cannot be opened. Check that it is synchronized, or select it again. Rules that you already use keep working.";

/** What the dashboard shows about the last synchronization. */
export interface TeamSyncStatus {
  readonly at: number;
  readonly text: string;
  readonly failed: boolean;
  /** Changes of this computer that wait for Share with Team. */
  readonly pending: number;
}

interface StoredMemory extends TeamMemory {
  /** Another folder can be another team, so nothing is known about it. */
  readonly folder: string;
}

/**
 * The team folder is the one source of truth. What changes there comes to this computer by
 * itself; what changes here goes there only when the person shares it. A program such as
 * OneDrive synchronizes the folder: CIMP itself uses no network. Every pack from the folder is
 * checked like an imported one.
 */
export class TeamRules implements vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  private readonly disposables: vscode.Disposable[];
  private watcher: vscode.Disposable | undefined;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<unknown> = Promise.resolve();
  private syncing = false;
  private announced = "";
  private last: TeamSyncStatus | undefined;

  public readonly onDidChange = this.changed.event;

  public constructor(
    private readonly knowledge: KnowledgeBase,
    private readonly user: RuleUser,
    private readonly memento: vscode.Memento,
    private readonly logger: Logger,
  ) {
    this.disposables = [
      this.changed,
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration(`cimp.${SETTING}`)) {
          this.last = undefined;
          this.watch();
          this.changed.fire();
          this.schedule();
        }
      }),
      // OneDrive or a network drive can change the folder while VS Code is in the background,
      // and a folder watcher can miss that.
      vscode.window.onDidChangeWindowState(({ focused }) => {
        if (focused && Date.now() - (this.last?.at ?? 0) > FOCUS_PAUSE) {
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
    // Started last, so that a failure above leaves no timer that keeps running.
    const interval = setInterval(() => this.schedule(), INTERVAL);
    this.disposables.push({ dispose: () => clearInterval(interval) });
    this.watch();
  }

  public get folder(): string | undefined {
    const value = vscode.workspace.getConfiguration("cimp").get<unknown>(SETTING);
    return typeof value === "string" && path.isAbsolute(value.trim()) ? path.normalize(value.trim()) : undefined;
  }

  /** Undefined until the first synchronization with the current folder. */
  public get status(): TeamSyncStatus | undefined {
    return this.last;
  }

  public dispose(): void {
    clearTimeout(this.timer);
    this.watcher?.dispose();
    this.disposables.forEach((item) => item.dispose());
  }

  /** `input` can be the path or a OneDrive or SharePoint link instead of the questions. */
  public async selectFolder(input: unknown): Promise<void> {
    const folder =
      typeof input !== "string"
        ? await this.chooseFolder()
        : parseTeamLink(input)
          ? await this.folderFromLink(input.trim())
          : input;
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
          `The team folder is ready (${folder}). Its rules come to you by itself${describe(result, ": ")}. Your own rules go into it only when you choose Share with Team${
            result.pending > 0 ? `: ${plural(result.pending)} ${result.pending === 1 ? "waits" : "wait"}` : ""
          }.`,
        );
      }
    });
  }

  /** Asks whether the folder is in OneDrive or behind a link, and finds it. */
  private async chooseFolder(): Promise<string | undefined> {
    const choice = await vscode.window.showQuickPick(
      [
        {
          label: "$(cloud) A folder in my OneDrive",
          detail: "Select the folder in OneDrive or in a SharePoint library that OneDrive synchronizes to this computer.",
          way: "onedrive" as const,
        },
        {
          label: "$(link) A OneDrive or SharePoint link",
          detail: "Paste the link of the team folder. CIMP finds where OneDrive keeps it on this computer.",
          way: "link" as const,
        },
      ],
      { title: "Select the Team Rules Folder", placeHolder: "Where is the folder of your team?" },
    );
    if (choice?.way === "onedrive") {
      return this.folderInOneDrive();
    }
    if (choice?.way === "link") {
      const link = await vscode.window.showInputBox({
        title: "Select the Team Rules Folder",
        prompt: "Paste the link of the team folder, as the browser shows it or as Copy link gives it.",
        placeHolder: "https://contoso.sharepoint.com/sites/Team/Shared Documents/CIMP Rules",
        ignoreFocusOut: true,
        validateInput: (value) => (parseTeamLink(value) ? undefined : "Paste a link that starts with https://"),
      });
      return link === undefined ? undefined : this.folderFromLink(link.trim());
    }
    return undefined;
  }

  /** The folder dialog, opened in OneDrive. With several OneDrive folders, asks which first. */
  private async folderInOneDrive(): Promise<string | undefined> {
    const { folders } = await findOneDrive(systemOneDriveEnvironment());
    const current = this.folder;
    let start = folders.find((folder) => current !== undefined && isWithin(folder, current)) === undefined ? undefined : current;
    if (start === undefined && folders.length === 1) {
      start = folders[0];
    } else if (start === undefined && folders.length > 1) {
      const picked = await vscode.window.showQuickPick(
        folders.map((folder) => ({ label: path.basename(folder), description: folder, folder })),
        { title: "Select the Team Rules Folder", placeHolder: "Which OneDrive has the team folder?" },
      );
      if (picked === undefined) {
        return undefined;
      }
      start = picked.folder;
    } else if (start === undefined) {
      void vscode.window.showInformationMessage("CIMP found no OneDrive on this computer. Select the team folder yourself.");
    }
    return this.browse(start ?? current);
  }

  /**
   * The folder where OneDrive keeps the folder of the link. CIMP itself opens no connection: if
   * OneDrive does not synchronize the folder yet, the browser opens the link so that the person
   * can choose Sync or Add shortcut to My files.
   */
  private async folderFromLink(link: string): Promise<string | undefined> {
    for (;;) {
      const locations = await findOneDrive(systemOneDriveEnvironment());
      const found = await resolveTeamLink(link, locations);
      if (found !== undefined) {
        this.logger.log("info", "Team rules folder found from its link");
        return found;
      }
      const answer = await vscode.window.showWarningMessage(
        "OneDrive does not synchronize this folder to this computer yet.",
        {
          modal: true,
          detail:
            "Open the link, choose Sync or Add shortcut to My files, and wait until the folder appears in File Explorer. Then choose Find It Again. A sharing link does not name the folder: if CIMP still cannot find it, select it yourself.",
        },
        "Open Link",
        "Find It Again",
        "Select It Myself",
      );
      if (answer === "Open Link") {
        await vscode.env.openExternal(vscode.Uri.parse(new URL(link).href));
      } else if (answer === "Select It Myself") {
        return this.browse(locations.folders[0] ?? this.folder);
      } else if (answer === undefined) {
        return undefined;
      }
    }
  }

  private async browse(start: string | undefined): Promise<string | undefined> {
    return (
      await vscode.window.showOpenDialog({
        title: "Select the Team Rules Folder",
        openLabel: "Use This Folder",
        canSelectFiles: false,
        canSelectFolders: true,
        ...(start === undefined ? {} : { defaultUri: vscode.Uri.file(start) }),
      })
    )?.[0]?.fsPath;
  }

  /** Takes over the team's rules after the last of several changes. Never writes the folder. */
  public schedule(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.sync(), DELAY);
  }

  /**
   * Synchronizes now, one run at a time. Only `outgoing`, which the person asks for with Share
   * with Team, writes the folder. Undefined if there is no readable folder.
   */
  public sync(outgoing = false): Promise<SyncResult | undefined> {
    const next = this.running.then(() => this.syncNow(outgoing));
    this.running = next.catch(() => undefined);
    return next.catch((error: unknown) => {
      this.logger.log("error", "The team rules were not synchronized", { reason: error instanceof Error ? error.message : "unknown error" });
      const readOnly = ["EACCES", "EPERM", "EROFS"].includes(errorCode(error));
      if (readOnly) {
        this.warnOnce(["CIMP may only read the team folder, so your rules were not put into it."]);
      }
      this.report(readOnly ? "CIMP may only read the team folder, so your rules were not put into it." : `It failed: ${error instanceof Error ? error.message : "unknown error"}`, true);
      return undefined;
    });
  }

  /**
   * For the commands Share Rules with Team (`outgoing`) and Get Team Rules: synchronizes and
   * says what happened.
   */
  public async syncAndReport(outgoing: boolean): Promise<void> {
    if (this.folder === undefined) {
      const choice = await vscode.window.showInformationMessage(
        "Select a folder that your team shares in OneDrive or SharePoint, or paste its link.",
        "Select Folder",
      );
      if (choice) {
        await this.selectFolder(undefined);
      }
      return;
    }
    const result = await this.sync(outgoing);
    if (outgoing && result) {
      try {
        // Learned fixes under their names from before 0.17.3 are replaced, so the folder has each once.
        await this.publish(this.knowledge.imported.map(({ id }) => id).filter((id) => learnedPackId(id) === id));
      } catch (error) {
        this.logger.log("warn", "Learned fixes were not put into the team folder", { reason: error instanceof Error ? error.message : "unknown error" });
      }
    }
    if (!result) {
      void vscode.window.showErrorMessage(NOT_AVAILABLE);
    } else if (outgoing) {
      void vscode.window.showInformationMessage(
        total(result) === 0 ? "The team folder already has all your rules." : `Shared with your team${describe(result, ": ")}.`,
      );
    } else {
      void vscode.window.showInformationMessage(
        total(result) === 0 ? "You have the team's rules already." : `Took over the team's rules${describe(result, ": ")}.`,
      );
    }
  }

  /** Puts the given packs into the team folder. Only Share with Team calls it. */
  private async publish(packIds: readonly string[]): Promise<void> {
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

  private async syncNow(outgoing: boolean): Promise<SyncResult | undefined> {
    const folder = this.folder;
    if (folder === undefined) {
      return undefined;
    }
    const memory = this.memory();
    this.syncing = true;
    let outcome: SyncOutcome | undefined;
    try {
      // Rules must not change while CIMP changes files. A later run takes them over.
      outcome = await syncWithTeam(new TeamFolder(folder), this.knowledge, memory, this.isIdle(), outgoing);
    } finally {
      this.syncing = false;
    }
    if (!outcome) {
      this.logger.log("warn", "The team rules folder cannot be read");
      this.report("The folder cannot be opened. Check that it is synchronized, for example by OneDrive.", true);
      return undefined;
    }
    const { result, problems } = outcome;
    await this.remember(outcome.memory);
    if (total(result) > 0) {
      this.logger.log("info", "Team rules synchronized", { ...result });
    }
    this.report(
      total(result) === 0 ? "You have the team's rules." : `${describe(result, "").replace(/^./, (first) => first.toUpperCase())}.`,
      problems.length > 0,
      problems.length > 0 ? ` ${plural(problems.length).replace("rule", "team rule")} cannot be used. The CIMP log names them.` : "",
      result.pending,
    );
    if (result.received + result.removedHere > 0) {
      await this.user.useChangedRules();
      void vscode.window.showInformationMessage(`CIMP took over rules from your team folder${describe(result, ": ")}.`);
    }
    this.warnOnce(problems);
    return result;
  }

  /** Keeps what happened for the dashboard, and shows it there. */
  private report(text: string, failed: boolean, more = "", pending = this.last?.pending ?? 0): void {
    this.last = { at: Date.now(), text: `${text}${more}`, failed, pending };
    this.changed.fire();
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
