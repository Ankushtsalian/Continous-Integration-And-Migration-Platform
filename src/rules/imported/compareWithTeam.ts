import type { ImportedPack } from "./KnowledgeBase";
import { hashDocument, type TeamContent, type TeamFile } from "./TeamFolder";

/** What this person and the team last agreed on. It shows who changed a rule since. */
export interface TeamMemory {
  /** Hash of the shared version by pack id. */
  readonly known: Readonly<Record<string, string>>;
  /** Hashes of versions that the person did not want. */
  readonly declined: readonly string[];
}

export interface TeamOffer {
  readonly file: TeamFile;
  /** The folder has more than one version of this pack. */
  readonly isConflict: boolean;
  /** Absent if the person does not have the pack. */
  readonly local?: ImportedPack;
  /** The person did not change or choose anything that this version would replace. */
  readonly isSafe: boolean;
  /** Not seen before, so it is worth a message. */
  readonly isNews: boolean;
}

export interface TeamComparison {
  readonly offers: readonly TeamOffer[];
  /** Packs from the team that somebody took out of the folder. */
  readonly removed: readonly ImportedPack[];
  /** The memory with everything that is the same on both sides now. */
  readonly memory: TeamMemory;
}

export function compareWithTeam(content: TeamContent, active: readonly ImportedPack[], memory: TeamMemory): TeamComparison {
  const local = new Map(active.map((item) => [item.id, { item, hash: hashDocument(item.document) }]));
  const before = new Map(Object.entries(memory.known));
  const known = new Map(before);
  const versions = versionsById(content);
  const offers: TeamOffer[] = [];
  for (const [id, files] of versions) {
    const mine = local.get(id);
    if (mine && files.some((file) => file.hash === mine.hash)) {
      known.set(id, mine.hash);
    }
    for (const file of files.filter((item) => item.hash !== mine?.hash)) {
      const isNews = file.hash !== before.get(id) && !memory.declined.includes(file.hash);
      offers.push({
        file,
        isConflict: files.length > 1,
        ...(mine ? { local: mine.item } : {}),
        isSafe: isNews && files.length === 1 && (mine === undefined || mine.hash === before.get(id)),
        isNews,
      });
    }
  }
  // An empty folder or an unreadable file more likely means that it is not synchronized yet.
  const isComplete = content.files.length > 0 && content.problems.length === 0;
  const isGone = (id: string, hash: string): boolean => isComplete && !versions.has(id) && before.get(id) === hash;
  return {
    offers,
    removed: [...local.values()].filter(({ item, hash }) => isGone(item.id, hash)).map(({ item }) => item),
    memory: { ...memory, known: Object.fromEntries(known) },
  };
}

/** Packs that the folder does not have in the version of this person, with what they would replace. */
export function findShareable(
  content: TeamContent,
  active: readonly ImportedPack[],
): { readonly item: ImportedPack; readonly replaces: readonly TeamFile[] }[] {
  return active.flatMap((item) => {
    const replaces = content.files.filter(({ id }) => id === item.id);
    const hash = hashDocument(item.document);
    return replaces.length > 0 && replaces.every((file) => file.hash === hash) ? [] : [{ item, replaces }];
  });
}

/** Two files with the same content are one version. */
function versionsById({ files }: TeamContent): Map<string, TeamFile[]> {
  const result = new Map<string, TeamFile[]>();
  for (const file of files) {
    const others = result.get(file.id) ?? [];
    if (!others.some(({ hash }) => hash === file.hash)) {
      result.set(file.id, [...others, file]);
    }
  }
  return result;
}
