import { planSync, type TeamMemory } from "./compareWithTeam";
import type { KnowledgeBase } from "./KnowledgeBase";
import { hashDocument, type TeamFile, type TeamFolder } from "./TeamFolder";

export interface SyncResult {
  readonly received: number;
  readonly shared: number;
  readonly removedHere: number;
  readonly removedThere: number;
  /** Changes of this computer that are not in the team folder, because only Share puts them there. */
  readonly pending: number;
}

export interface SyncOutcome {
  readonly result: SyncResult;
  /** The new last common versions, to keep for the next run. */
  readonly memory: TeamMemory;
  /** Team files that cannot be used, and packs that cannot be removed. */
  readonly problems: readonly string[];
}

/**
 * Brings the packs of the team folder to this computer. With `outgoing`, which only the person
 * asks for, it also puts the packs of this computer into the folder; otherwise the folder is the
 * one source of truth and is never written. `idle` false means that the rules of this computer
 * must not change now: a later run takes them over. Undefined if the folder cannot be read.
 */
export async function syncWithTeam(
  team: TeamFolder,
  knowledge: KnowledgeBase,
  memory: TeamMemory,
  idle: boolean,
  outgoing = false,
): Promise<SyncOutcome | undefined> {
  const content = await team.read();
  if (!content) {
    return undefined;
  }
  const full = planSync(content, knowledge.imported, memory);
  // Without Share, a pack that the team changed since the last common version comes in, even if
  // it changed here too. What only changed here waits for Share.
  const newest = (files: readonly TeamFile[]): TeamFile | undefined =>
    files.reduce<TeamFile | undefined>((best, file) => (best && best.modifiedAt >= file.modifiedAt ? best : file), undefined);
  const teamWins = outgoing
    ? []
    : full.put.flatMap(({ item, replaces }) => {
        const file = newest(replaces);
        return file && file.hash !== memory.known[item.id] && file.hash !== hashDocument(item.document) ? [file] : [];
      });
  const won = new Set(teamWins.map(({ id }) => id));
  const waiting = outgoing ? [] : full.put.filter(({ item }) => !won.has(item.id));
  const plan = outgoing ? full : { ...full, take: [...full.take, ...teamWins], put: [], delete: [] };
  const known = new Map(Object.entries(plan.same));
  const problems = content.problems.map(({ fileName, reason }) => `${fileName}: ${reason}`);
  let received = 0;
  let removedHere = 0;
  let shared = 0;
  let removedThere = 0;
  const keepBase = (id: string): void => {
    const base = memory.known[id];
    if (!known.has(id) && base !== undefined) {
      known.set(id, base);
    }
  };
  // A run that stops half way is safe to repeat: what is already the same counts as the same.
  if (idle && plan.take.length > 0) {
    // Checked like an imported pack. One that does not fit stops no other.
    const { selection, problems: unusable } = await knowledge.inspectShared(plan.take);
    problems.push(...unusable.map(({ id, reason }) => `${id}: ${reason}`));
    if (selection) {
      await knowledge.install(selection);
      selection.packs.forEach((pack) => known.set(pack.id, hashDocument(pack.document)));
      received = selection.packs.length;
    }
  }
  // What was not taken over keeps its last common version, so that the next run decides the same.
  plan.take.forEach(({ id }) => keepBase(id));
  for (const item of plan.drop) {
    if (!idle) {
      keepBase(item.id);
      continue;
    }
    try {
      await knowledge.remove(item.id);
      removedHere += 1;
    } catch (error) {
      // Another pack needs it. It stays, and goes back into the folder in the next run.
      problems.push(`${item.id}: ${error instanceof Error ? error.message : "cannot be removed"}`);
    }
  }
  for (const { item, replaces } of plan.put) {
    await team.write(item.id, item.document, replaces);
    known.set(item.id, hashDocument(item.document));
    shared += 1;
  }
  for (const file of plan.delete) {
    await team.remove(file);
    removedThere += 1;
  }
  // What waits for Share keeps its last common version, so that the next run decides the same.
  waiting.forEach(({ item }) => keepBase(item.id));
  const deleted = outgoing ? [] : [...new Set(full.delete.map(({ id }) => id))];
  deleted.forEach(keepBase);
  return {
    result: { received, shared, removedHere, removedThere, pending: waiting.length + deleted.length },
    memory: { known: Object.fromEntries(known), declined: memory.declined },
    problems,
  };
}
