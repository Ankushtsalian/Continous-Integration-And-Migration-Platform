import type { ImportedPack } from "./KnowledgeBase";
import { hashDocument, type TeamContent, type TeamFile } from "./TeamFolder";

/** What this computer and the team folder last had in common. It shows which side changed a rule since. */
export interface TeamMemory {
  /** Hash of the shared version by pack id. */
  readonly known: Readonly<Record<string, string>>;
  /** Not used since rules are synchronized by themselves. Kept so that stored memory still reads. */
  readonly declined: readonly string[];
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

/** What makes this computer and the team folder hold the same rule packs. */
export interface SyncPlan {
  /** Versions of the team that this computer takes over. */
  readonly take: readonly TeamFile[];
  /** Packs of this computer that go into the folder, with the files that they replace. */
  readonly put: readonly { readonly item: ImportedPack; readonly replaces: readonly TeamFile[] }[];
  /** Packs that somebody took out of the folder, so this computer removes them too. */
  readonly drop: readonly ImportedPack[];
  /** Files of packs that were removed on this computer. */
  readonly delete: readonly TeamFile[];
  /** Hash by pack id of the last common version, for packs that need nothing now. */
  readonly same: Readonly<Record<string, string>>;
}

/**
 * Compares both sides with the last version that they had in common. A side that still
 * has that version did not change, so the other side wins. If both changed, the newer one
 * wins. A removal counts only if the other side did not change the pack since.
 */
export function planSync(content: TeamContent, active: readonly ImportedPack[], memory: TeamMemory): SyncPlan {
  const local = new Map(active.map((item) => [item.id, { item, hash: hashDocument(item.document) }]));
  const versions = versionsById(content);
  // An empty folder or an unreadable file more likely means that it is not synchronized yet.
  const isComplete = content.files.length > 0 && content.problems.length === 0;
  const plan = { take: [] as TeamFile[], put: [] as SyncPlan["put"][number][], drop: [] as ImportedPack[], delete: [] as TeamFile[], same: {} as Record<string, string> };
  for (const id of new Set([...local.keys(), ...versions.keys()])) {
    const mine = local.get(id);
    const files = content.files.filter((file) => file.id === id);
    const newest = files.reduce<TeamFile | undefined>((best, file) => (best && best.modifiedAt >= file.modifiedAt ? best : file), undefined);
    const base = memory.known[id];
    if (mine && newest) {
      if (files.length === 1 && files[0]?.hash === mine.hash) {
        plan.same[id] = mine.hash;
      } else if (files.some((file) => file.hash === mine.hash)) {
        // Copies from a synchronization conflict: the version of this computer is one of them.
        plan.put.push({ item: mine.item, replaces: files });
      } else if (mine.hash === base || (newest.hash !== base && newest.modifiedAt > Date.parse(mine.item.importedAt))) {
        plan.take.push(newest);
      } else {
        plan.put.push({ item: mine.item, replaces: files });
      }
    } else if (mine) {
      if (base === undefined || mine.hash !== base) {
        plan.put.push({ item: mine.item, replaces: [] });
      } else if (isComplete) {
        plan.drop.push(mine.item);
      } else {
        // Decided once the folder is complete. Until then the common version stays known.
        plan.same[id] = base;
      }
    } else if (newest) {
      if (base !== undefined && files.every((file) => file.hash === base)) {
        plan.delete.push(...files);
      } else {
        plan.take.push(newest);
      }
    }
  }
  return plan;
}
