import path from "node:path";
import * as vscode from "vscode";
import type { Logger } from "../core/contracts";
import {
  compareWithTeam,
  findShareable,
  type TeamComparison,
  type TeamMemory,
  type TeamOffer,
} from "../rules/imported/compareWithTeam";
import type { ImportedPack, KnowledgeBase } from "../rules/imported/KnowledgeBase";
import { isLearned } from "../rules/imported/lessons";
import { hashDocument, TeamFolder, type TeamContent } from "../rules/imported/TeamFolder";
import { learnedPackId } from "../rules/imported/lessons";
import { errorCode } from "../utils/guards";
import type { RuleUser } from "./rulePacks";

const SETTING = "teamRulesFolder";
const MEMORY = "cimp.teamRules";
const SCHEME = "cimp-team";
const MAX_LISTED = 12;
const MAX_TEXT = 300;
const NOT_AVAILABLE =
  "The team folder cannot be opened. Check that it is synchronized, or select it again. Rules that you already use keep working.";

interface StoredMemory extends TeamMemory {
  /** Another folder can be another team, so nothing is known about it. */
  readonly folder: string;
}

interface ReviewItem extends vscode.QuickPickItem {
  readonly offer?: TeamOffer;
  readonly remove?: ImportedPack;
}

/**
 * Shares rule packs through a folder that a program such as OneDrive synchronizes. CIMP
 * itself uses no network. Nothing is shared or used before the person agrees.
 */
export class TeamRules implements vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  private readonly disposables: readonly vscode.Disposable[];
  private readonly documents = new Map<string, string>();
  private announced = "";

  public readonly onDidChange = this.changed.event;

  public constructor(
    private readonly knowledge: KnowledgeBase,
    private readonly user: RuleUser,
    private readonly memento: vscode.Memento,
    private readonly logger: Logger,
  ) {
    this.disposables = [
      this.changed,
      vscode.workspace.registerTextDocumentContentProvider(SCHEME, {
        provideTextDocumentContent: ({ path: name }) => this.documents.get(name) ?? "",
      }),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration(`cimp.${SETTING}`)) {
          this.changed.fire();
        }
      }),
    ];
  }

  public get folder(): string | undefined {
    const value = vscode.workspace.getConfiguration("cimp").get<unknown>(SETTING);
    return typeof value === "string" && path.isAbsolute(value.trim()) ? path.normalize(value.trim()) : undefined;
  }

  public dispose(): void {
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
      const found = await this.compare();
      if (!found) {
        void vscode.window.showWarningMessage("The team folder cannot be opened. Select an existing folder with its full path.");
      } else if (found.offers.some(({ isNews }) => isNews)) {
        await this.review();
      } else {
        void vscode.window.showInformationMessage("The team folder is ready. Use CIMP: Share Rules with Team to add your rules.");
      }
    });
  }

  /** Says once that there is something new. Never waits for the person. */
  public async check(): Promise<void> {
    if (this.folder === undefined) {
      return;
    }
    try {
      const found = await this.compare();
      if (!found) {
        this.logger.log("warn", "The team rules folder cannot be read");
        return;
      }
      await this.remember(found.memory);
      const news = found.offers.filter(({ isNews }) => isNews);
      const key = [...news.map(({ file }) => file.hash), ...found.removed.map(({ id }) => id)].join();
      if (key === "" || key === this.announced) {
        return;
      }
      this.announced = key;
      const idsOf = (offers: readonly TeamOffer[]): number => new Set(offers.map(({ file }) => file.id)).size;
      const parts = [
        { total: idsOf(news.filter(({ local }) => !local)), word: "new" },
        { total: idsOf(news.filter(({ local }) => local)), word: "changed" },
        { total: found.removed.length, word: "removed" },
      ].flatMap(({ total, word }) => (total > 0 ? `${total} ${word}` : []));
      void vscode.window
        .showInformationMessage(`Rules from your team: ${parts.join(", ")}.`, "Review")
        .then((choice) => (choice === undefined ? undefined : this.review()));
    } catch (error) {
      this.logger.log("error", "The team rules were not checked", {
        reason: error instanceof Error ? error.message : "unknown error",
      });
    }
  }

  /** Shows every difference, also those that the person declined before. */
  public async review(): Promise<void> {
    if ((await this.requireFolder()) === undefined) {
      return;
    }
    await this.attempt("The team rules were not taken over.", async () => {
      const found = await this.compare();
      if (!found) {
        void vscode.window.showErrorMessage(NOT_AVAILABLE);
        return;
      }
      const { offers, removed, content } = found;
      warnAbout(content.problems.map(({ fileName, reason }) => `${fileName}: ${reason}`));
      if (offers.length + removed.length === 0) {
        await this.remember(found.memory);
        void vscode.window.showInformationMessage("You have all usable rules of your team.");
        return;
      }
      const items: ReviewItem[] = [...offers.map(describeOffer), ...removed.map(describeRemoved)];
      const picked = await vscode.window.showQuickPick(items, {
        canPickMany: true,
        ignoreFocusOut: true,
        matchOnDetail: true,
        title: "Rules from Your Team",
        placeHolder: "Choose what to take over. CIMP does not announce the rest again",
      });
      if (picked) {
        await this.takeOver(
          found,
          picked.flatMap(({ offer }) => offer ?? []),
          picked.flatMap(({ remove }) => remove ?? []),
        );
      }
    });
  }

  /**
   * Puts the given packs into the team folder without asking, for fixes that the developer
   * already agreed to keep. Packs that the folder already has in another version stay as
   * they are, because somebody chose that version. Throws if the folder cannot be written.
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
    const candidates = findShareable(content, this.knowledge.imported).filter(
      ({ item, replaces }) => wanted.has(item.id) && replaces.length === 0,
    );
    for (const { item } of candidates) {
      // The same fix under its name from before 0.17.3 is replaced, so the folder has it once.
      const older = content.files.filter(({ id }) => id !== item.id && learnedPackId(id) === item.id);
      await team.write(item.id, item.document, older);
      const { known, declined } = this.memory();
      await this.remember({ known: { ...known, [item.id]: hashDocument(item.document) }, declined });
    }
    if (candidates.length > 0) {
      this.logger.log("info", "Learned fixes put into the team folder", { packs: candidates.length });
    }
  }

  public async share(): Promise<void> {
    const folder = await this.requireFolder();
    if (folder === undefined) {
      return;
    }
    await this.attempt("The rules were not shared.", async () => {
      const team = new TeamFolder(folder);
      const content = await team.read();
      if (!content) {
        void vscode.window.showErrorMessage(NOT_AVAILABLE);
        return;
      }
      const candidates = findShareable(content, this.knowledge.imported);
      if (candidates.length === 0) {
        void vscode.window.showInformationMessage(
          this.knowledge.imported.length === 0 ? "You have no rules of your own yet." : "Your team already has all your rules.",
        );
        return;
      }
      const chosen = await vscode.window.showQuickPick(
        candidates.map((candidate) => ({
          label: plain(candidate.item.pack.title),
          description: `${kindOf(candidate.item.pack)}${candidate.replaces.length > 0 ? ", replaces the version of your team" : ""}`,
          detail: summaryOf(candidate.item.pack),
          picked: isLearned(candidate.item.id) && candidate.replaces.length === 0,
          candidate,
        })),
        {
          canPickMany: true,
          ignoreFocusOut: true,
          matchOnDetail: true,
          title: "Share Rules with Team",
          placeHolder: "Choose the rules that your team can use",
        },
      );
      const selected = chosen?.map(({ candidate }) => candidate) ?? [];
      if (selected.length === 0 || !(await this.confirmSharing(selected.map(({ item }) => item)))) {
        return;
      }
      // Somebody can have shared a rule while the questions were open.
      const now = await team.read();
      const versionsOf = (state: TeamContent, id: string): string =>
        state.files.flatMap((file) => (file.id === id ? `${file.fileName} ${file.hash}` : [])).join();
      if (!now || selected.some(({ item }) => versionsOf(now, item.id) !== versionsOf(content, item.id))) {
        void vscode.window.showWarningMessage("The team folder has just changed, so nothing was shared. Try again.");
        return;
      }
      for (const { item, replaces } of selected) {
        await team.write(item.id, item.document, replaces);
        const { known, declined } = this.memory();
        await this.remember({ known: { ...known, [item.id]: hashDocument(item.document) }, declined });
      }
      this.logger.log("info", "Rules shared with the team", { packs: selected.length });
      void vscode.window.showInformationMessage(
        `CIMP put ${plural(selected.length)} into the team folder. Your team gets them when the folder is synchronized.`,
      );
    });
  }

  private async takeOver(
    { offers, removed, memory }: TeamComparison,
    wanted: readonly TeamOffer[],
    unwanted: readonly ImportedPack[],
  ): Promise<void> {
    if (new Set(wanted.map(({ file }) => file.id)).size < wanted.length) {
      void vscode.window.showWarningMessage("Choose only one version of each rule. Nothing was changed.");
      return;
    }
    const { selection, problems } = await this.knowledge.inspectShared(wanted.map(({ file }) => file));
    warnAbout(problems.map(({ id, reason }) => `${id}: ${reason}`));
    const packs = selection?.packs ?? [];
    const changes = packs.length + unwanted.length;
    if (changes > 0) {
      const lines = [
        ...packs.map(({ id, pack }) => `${id}${selection?.replaces.includes(id) ? " (replaces yours)" : ""}: ${summaryOf(pack)}`),
        ...unwanted.map(({ id }) => `${id}: is removed`),
      ];
      const choice = await vscode.window.showInformationMessage(
        `Take over ${plural(changes)} from your team?`,
        {
          modal: true,
          detail: `${listed(lines)}\n\nCIMP reads rules as data and does not run them. They can propose changes to your code, and Auto-fix asks before it makes them.`,
        },
        "Use Rules",
      );
      if (choice !== "Use Rules") {
        return;
      }
      this.user.requireIdle();
    }

    const known = new Map(Object.entries(memory.known));
    const declined = new Set(memory.declined);
    for (const offer of offers) {
      const { id, hash } = offer.file;
      if (!wanted.includes(offer)) {
        declined.add(hash);
      } else if (packs.some((pack) => pack.id === id)) {
        // Others stay news, because they can work after an update of CIMP.
        known.set(id, hash);
        declined.delete(hash);
      }
    }
    // What the person keeps is their own from now on.
    removed.forEach(({ id }) => known.delete(id));
    try {
      if (selection) {
        await this.knowledge.install(selection);
      }
      for (const { id } of unwanted) {
        await this.knowledge.remove(id);
      }
      await this.remember({ known: Object.fromEntries(known), declined: [...declined] });
    } finally {
      if (changes > 0) {
        await this.user.useChangedRules();
        this.changed.fire();
      }
    }
    if (changes > 0) {
      void vscode.window.showInformationMessage("The rules of your team are active in every project.");
    }
  }

  private async confirmSharing(items: readonly ImportedPack[]): Promise<boolean> {
    const question = `Share ${plural(items.length)} with your team?`;
    const choice = await vscode.window.showInformationMessage(
      question,
      {
        modal: true,
        detail: `${listed(items.map(({ id, pack }) => `${id}: ${summaryOf(pack)}`))}\n\nEveryone who can open the team folder can read them. Use Show Contents to check that they have no secrets or private names.`,
      },
      "Share",
      "Show Contents",
    );
    if (choice !== "Show Contents") {
      return choice === "Share";
    }
    const uri = vscode.Uri.from({ scheme: SCHEME, path: `/Rules-to-share-${this.documents.size + 1}.json` });
    this.documents.set(uri.path, `${JSON.stringify(items.map(({ document }) => document), null, 2)}\n`);
    await vscode.window.showTextDocument(uri, { preview: true });
    return (await vscode.window.showInformationMessage(question, "Share", "Cancel")) === "Share";
  }

  private async requireFolder(): Promise<string | undefined> {
    if (this.folder === undefined) {
      const choice = await vscode.window.showInformationMessage(
        "Select a folder that your team shares, for example in OneDrive or SharePoint.",
        "Select Folder",
      );
      if (choice) {
        await this.selectFolder(undefined);
      }
      return undefined;
    }
    return this.folder;
  }

  private async compare(): Promise<(TeamComparison & { readonly content: TeamContent }) | undefined> {
    const content = this.folder === undefined ? undefined : await new TeamFolder(this.folder).read();
    return content && { ...compareWithTeam(content, this.knowledge.imported, this.memory()), content };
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

function describeOffer(offer: TeamOffer): ReviewItem {
  const { file, isConflict, local, isSafe } = offer;
  return {
    label: plain(file.pack.title),
    description: [
      kindOf(file.pack),
      local ? "replaces yours" : "new",
      ...(isConflict ? [`one of several versions: ${file.fileName}`] : []),
    ].join(", "),
    detail: summaryOf(file.pack),
    picked: isSafe,
    offer,
  };
}

function describeRemoved(item: ImportedPack): ReviewItem {
  return {
    label: `Remove: ${plain(item.pack.title)}`,
    description: "your team removed it",
    detail: summaryOf(item.pack),
    remove: item,
  };
}

function kindOf(pack: ImportedPack["pack"]): string {
  if ("coverage" in pack) {
    return "rule pack";
  }
  if (pack.rules.length === 0) {
    return "known solution";
  }
  return pack.rules.some((rule) => rule.patterns.some(({ fix }) => fix)) ? "automatic fix" : "found automatically";
}

function summaryOf(pack: ImportedPack["pack"]): string {
  const solution = "coverage" in pack ? undefined : pack.solutions?.[0]?.text;
  const text = solution ?? plural(pack.rules.length);
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}...` : text;
}

function warnAbout(problems: readonly string[]): void {
  if (problems.length > 0) {
    void vscode.window.showWarningMessage(
      `CIMP cannot use these team rules. ${problems.slice(0, 3).join(" ")}${problems.length > 3 ? ` And ${problems.length - 3} more.` : ""}`,
    );
  }
}

function listed(lines: readonly string[]): string {
  return [...lines.slice(0, MAX_LISTED), ...(lines.length > MAX_LISTED ? [`and ${lines.length - MAX_LISTED} more`] : [])].join("\n");
}

/** Rule titles mark code with backticks. */
function plain(title: string): string {
  return title.replaceAll("`", "");
}

function plural(rules: number): string {
  return rules === 1 ? "1 rule" : `${rules} rules`;
}
