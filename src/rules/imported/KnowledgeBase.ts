import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { Logger, RuleCompiler } from "../../core/contracts";
import type { RulePack } from "../../models/migrationRule";
import type { SourceRulePack } from "../../models/sourceRule";
import { asRecord, errorCode, unique } from "../../utils/guards";
import { RulePackError } from "../loader/fields";
import { parsePack, type Knowledge } from "../loader/rulePackLoader";
import { RuleRegistry } from "../registry/RuleRegistry";
import { isLearned, learnedPackId, readLessons, withoutStage, type LessonProblem } from "./lessons";
import type { ImportedPackStore, StoredPack } from "./ImportedPackStore";

const MAX_BYTES = 2_000_000;
/** Tells fixes that this person got from Claude from those of somebody else. */
const OWN_LESSONS = "learned.json";
export const RULE_PACK_EXTENSIONS = ["json", "js", "cjs", "mjs", "ts", "cts", "mts"] as const;

type AnyPack = RulePack | SourceRulePack;

export interface ImportedPack extends StoredPack {
  readonly pack: AnyPack;
}

/** Checked packs that are not active yet. */
export interface PackImport {
  readonly packs: readonly ImportedPack[];
  /** Ids of imported packs that this import replaces. */
  readonly replaces: readonly string[];
  readonly registry: RuleRegistry;
}

export interface LearnedLesson {
  readonly ruleId: string;
  readonly solution: string;
  readonly kind: "fix" | "search" | "solution";
}

/** The bundled rules together with the rule packs that the developer imported. */
export class KnowledgeBase {
  private current: RuleRegistry;
  private active: readonly ImportedPack[] = [];
  private readonly listeners = new Set<() => void>();

  /** Called after the imported packs changed, for example to keep the team folder the same. */
  public onDidChange(listener: () => void): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  public constructor(
    private readonly bundled: Knowledge,
    private readonly store: ImportedPackStore,
    private readonly compiler: RuleCompiler,
    private readonly logger: Logger,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.current = new RuleRegistry(bundled.packs, bundled.sourcePacks);
  }

  public get registry(): RuleRegistry {
    return this.current;
  }

  public get imported(): readonly ImportedPack[] {
    return this.active;
  }

  /**
   * Loads the stored packs. A pack that no longer fits, for example after an update of
   * CIMP, is left out and returned with the reason. It never stops the other rules.
   */
  public async load(): Promise<{ readonly id: string; readonly reason: string }[]> {
    let waiting = await this.store.list();
    let failures: { id: string; reason: string }[] = [];
    let progress = true;
    // A pack can refer to rules of another imported pack, so failed ones get another chance.
    while (waiting.length > 0 && progress) {
      progress = false;
      failures = [];
      const failed: StoredPack[] = [];
      for (const stored of waiting) {
        try {
          const next = [...this.active, { ...stored, pack: parsePack(stored.document) }];
          this.current = await this.combine(next);
          this.active = next;
          progress = true;
        } catch (error) {
          failed.push(stored);
          failures.push({ id: stored.id, reason: reasonOf(error) });
        }
      }
      waiting = failed;
    }
    for (const { id, reason } of failures) {
      this.logger.log("error", "An imported rule pack was not loaded", { id, reason });
    }
    return failures;
  }

  /** Reads and checks files that the developer chose, together with all active rules. Changes nothing. */
  public async inspect(files: readonly string[]): Promise<PackImport> {
    const packs: ImportedPack[] = [];
    for (const file of files) {
      const fileName = path.basename(file);
      try {
        const document = await this.read(file);
        const pack = parsePack(document);
        if (packs.some((item) => item.id === pack.id)) {
          throw new RulePackError(`The rule pack ${pack.id} was selected twice.`);
        }
        packs.push({ id: pack.id, importedAt: this.now().toISOString(), fileName, document, pack });
      } catch (error) {
        throw new RulePackError(`${fileName}: ${reasonOf(error)}`, { cause: error });
      }
    }
    if (packs.length === 0) {
      throw new RulePackError("No file was selected.");
    }
    return this.select(packs);
  }

  /**
   * Checks the fixes that an assistant wrote down, and leaves out known ones. Changes
   * nothing: `install` keeps the selection.
   */
  public async learn(content: string): Promise<{
    readonly selection?: PackImport;
    readonly lessons: readonly LearnedLesson[];
    readonly problems: readonly LessonProblem[];
    /** Migration rules that the file says something about. */
    readonly covered: ReadonlySet<string>;
  }> {
    const { lessons, problems, covered } = readLessons(content, this.current);
    const packs = new Map<string, ImportedPack>();
    const accepted = new Map<string, LearnedLesson>();
    for (const { ruleId, document, pack, solution, example } of lessons) {
      const known = this.active.find(({ id }) => id === pack.id);
      // The person chose the version of the team. An older file in a project must not undo that.
      if (known && (known.fileName !== OWN_LESSONS || JSON.stringify(known.document) === JSON.stringify(document))) {
        continue;
      }
      const item = { id: pack.id, importedAt: this.now().toISOString(), fileName: OWN_LESSONS, document, pack };
      const [rule] = "coverage" in pack ? [] : pack.rules;
      try {
        await this.select([item]);
        const problem = rule && example ? await this.compiler.testExample(rule, example) : undefined;
        if (problem !== undefined) {
          throw new RulePackError(problem);
        }
      } catch (error) {
        problems.push({ lesson: ruleId, reason: reasonOf(error) });
        continue;
      }
      packs.set(pack.id, item);
      accepted.set(pack.id, {
        ruleId,
        solution,
        kind: !rule ? "solution" : rule.patterns.some(({ fix }) => fix) ? "fix" : "search",
      });
    }
    return {
      ...(packs.size > 0 ? { selection: await this.select([...packs.values()]) } : {}),
      lessons: [...accepted.values()],
      problems,
      covered,
    };
  }

  /**
   * Checks packs that other people shared, each on its own, so that one that does not fit
   * stops no other. Changes nothing: `install` keeps the selection.
   */
  public async inspectShared(
    files: readonly { readonly fileName: string; readonly document: unknown; readonly pack: AnyPack }[],
  ): Promise<{
    readonly selection?: PackImport;
    readonly problems: readonly { readonly id: string; readonly reason: string }[];
  }> {
    const importedAt = this.now().toISOString();
    let waiting: ImportedPack[] = files.map(({ fileName, document, pack }) => ({
      id: pack.id,
      importedAt,
      fileName: fileName === OWN_LESSONS ? `team-${fileName}` : fileName,
      document,
      pack,
    }));
    let selection: PackImport | undefined;
    let problems: { id: string; reason: string }[] = [];
    let progress = true;
    // A pack can refer to rules of another one, so failed ones get another chance.
    while (waiting.length > 0 && progress) {
      progress = false;
      problems = [];
      const failed: ImportedPack[] = [];
      for (const item of waiting) {
        try {
          const next = await this.select([...(selection?.packs ?? []), item]);
          await this.checkLesson(item);
          selection = next;
          progress = true;
        } catch (error) {
          failed.push(item);
          problems.push({ id: item.id, reason: reasonOf(error) });
        }
      }
      waiting = failed;
    }
    return { ...(selection ? { selection } : {}), problems };
  }

  /** A shared fix from Claude has to meet the same conditions as one that was just written down. */
  private async checkLesson({ id, document, pack }: ImportedPack): Promise<void> {
    if (!isLearned(id) || "coverage" in pack) {
      return;
    }
    const { before, after } = asRecord(asRecord(document).example);
    for (const rule of pack.rules) {
      if (rule.patterns.some(({ fix }) => fix && fix.risk !== "high")) {
        throw new RulePackError("A learned fix must be high risk.");
      }
      if (typeof before !== "string" || typeof after !== "string") {
        throw new RulePackError("A learned rule needs its example.");
      }
      const problem = await this.compiler.testExample(rule, { before, after });
      if (problem !== undefined) {
        throw new RulePackError(problem);
      }
    }
  }

  private async select(packs: readonly ImportedPack[]): Promise<PackImport> {
    const ids = new Set(packs.map((pack) => pack.id));
    const kept = this.active.filter((pack) => !ids.has(pack.id));
    return {
      packs,
      replaces: this.active.filter((pack) => ids.has(pack.id)).map((pack) => pack.id),
      registry: await this.combine([...kept, ...packs]),
    };
  }

  public async install({ packs }: PackImport): Promise<void> {
    const ids = new Set(packs.map((pack) => pack.id));
    // A learned pack replaces the same fix under its name from before 0.17.3.
    const older = this.active.filter((pack) => !ids.has(pack.id) && ids.has(learnedPackId(pack.id)));
    const next = [...this.active.filter((pack) => !ids.has(pack.id) && !older.includes(pack)), ...packs];
    // Checked again, because other packs could have changed since the inspection.
    const registry = await this.combine(next);
    for (const { id, importedAt, fileName, document } of packs) {
      await this.store.save({ id, importedAt, fileName, document });
    }
    for (const { id } of older) {
      await this.store.remove(id);
    }
    this.current = registry;
    this.active = next;
    this.logger.log("info", "Rule packs imported", { packs: [...ids].join(", ") });
    this.listeners.forEach((listener) => listener());
  }

  /**
   * Before 0.17.3, the same learned fix was kept once for each stage of its deprecation.
   * Keeps one of them under the name of the deprecation. Returns the packs that it created.
   */
  public async mergeLearnedStages(): Promise<string[]> {
    const merged = new Map<string, ImportedPack>();
    for (const item of this.active) {
      const renamed = withoutStage(item.document);
      if (renamed && !this.active.some(({ id }) => id === learnedPackId(item.id))) {
        const pack = renamed.pack;
        // The newest copy wins: it is what was learned last.
        const other = merged.get(pack.id);
        if (!other || other.importedAt < item.importedAt) {
          merged.set(pack.id, { id: pack.id, importedAt: item.importedAt, fileName: item.fileName, document: renamed.document, pack });
        }
      }
    }
    const stale = this.active.filter(({ id }) => learnedPackId(id) !== id && this.active.some((pack) => pack.id === learnedPackId(id)));
    if (merged.size === 0 && stale.length === 0) {
      return [];
    }
    await this.install(await this.select([...merged.values(), ...this.active.filter(({ id }) => stale.some((item) => learnedPackId(item.id) === id))]));
    this.logger.log("info", "Learned fixes merged", { packs: [...merged.keys()].join(", ") });
    return [...merged.keys()];
  }

  public async remove(id: string): Promise<void> {
    const next = this.active.filter((pack) => pack.id !== id);
    if (next.length === this.active.length) {
      throw new RulePackError(`The rule pack ${id} is not imported.`);
    }
    let registry: RuleRegistry;
    try {
      registry = await this.combine(next);
    } catch (error) {
      throw new RulePackError(`Another imported rule pack needs ${id}. Remove that one first. ${reasonOf(error)}`, {
        cause: error,
      });
    }
    await this.store.remove(id);
    this.current = registry;
    this.active = next;
    this.logger.log("info", "Rule pack removed", { pack: id });
    this.listeners.forEach((listener) => listener());
  }

  private async combine(imported: readonly ImportedPack[]): Promise<RuleRegistry> {
    const packs = imported.map((item) => item.pack);
    const ids = [...this.bundled.packs, ...this.bundled.sourcePacks, ...packs].map((pack) => pack.id);
    if (unique(ids).length !== ids.length) {
      throw new RulePackError("A rule pack with this id is part of CIMP. Use another id.");
    }
    const sourcePacks = packs.filter((pack): pack is SourceRulePack => !("coverage" in pack));
    const registry = new RuleRegistry(
      [...this.bundled.packs, ...packs.filter((pack): pack is RulePack => "coverage" in pack)],
      [...this.bundled.sourcePacks, ...sourcePacks],
    );
    await this.compiler.verify(sourcePacks.flatMap((pack) => pack.rules));
    return registry;
  }

  private async read(file: string): Promise<unknown> {
    const extension = path.extname(file).slice(1).toLowerCase();
    if (!RULE_PACK_EXTENSIONS.some((item) => item === extension)) {
      throw new RulePackError(`A rule pack is one of these file types: ${RULE_PACK_EXTENSIONS.join(", ")}.`);
    }
    const information = await stat(file);
    if (!information.isFile() || information.size > MAX_BYTES) {
      throw new RulePackError(`It is not a file of at most ${MAX_BYTES / 1_000_000} MB.`);
    }
    const text = (await readFile(file, "utf8")).replace(/^﻿/, "");
    return extension === "json" ? (JSON.parse(text) as unknown) : this.compiler.readModule(path.basename(file), text);
  }
}

/** Never quotes the file: the message of a JSON error contains a part of it. */
function reasonOf(error: unknown): string {
  if (error instanceof RulePackError) {
    return error.message;
  }
  return error instanceof SyntaxError ? "It is not valid JSON." : `It cannot be read (${errorCode(error)}).`;
}
