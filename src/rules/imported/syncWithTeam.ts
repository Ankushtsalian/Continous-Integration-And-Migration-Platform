import { planSync, type TeamMemory } from "./compareWithTeam";
import type { KnowledgeBase } from "./KnowledgeBase";
import { hashDocument, type TeamFolder } from "./TeamFolder";

export interface SyncResult {
  readonly received: number;
  readonly shared: number;
  readonly removedHere: number;
  readonly removedThere: number;
}

export interface SyncOutcome {
  readonly result: SyncResult;
  /** The new last common versions, to keep for the next run. */
  readonly memory: TeamMemory;
  /** Team files that cannot be used, and packs that cannot be removed. */
  readonly problems: readonly string[];
}

/**
 * Makes this computer and the team folder hold the same packs. `idle` false means that
 * the rules of this computer must not change now: only the folder is changed then, and a
 * later run takes the rest over. Undefined if the folder cannot be read.
 */
export async function syncWithTeam(
  team: TeamFolder,
  knowledge: KnowledgeBase,
  memory: TeamMemory,
  idle: boolean,
): Promise<SyncOutcome | undefined> {
  const content = await team.read();
  if (!content) {
    return undefined;
  }
  const plan = planSync(content, knowledge.imported, memory);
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
  return {
    result: { received, shared, removedHere, removedThere },
    memory: { known: Object.fromEntries(known), declined: memory.declined },
    problems,
  };
}
