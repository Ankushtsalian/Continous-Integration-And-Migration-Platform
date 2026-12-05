import type { BindingRemoval, CodeChange, TextEdit } from "../../models/sourceAnalysis";

export class OverlappingEditsError extends Error {
  public constructor() {
    super("Two changes edit the same text.");
    this.name = "OverlappingEditsError";
  }
}

type Change = Pick<CodeChange, "edits" | "removals" | "additions">;

/** Resolves changes into ordered edits that do not overlap. Any subset of a file's changes is valid. */
export function combineChanges(text: string, changes: readonly Change[]): TextEdit[] {
  const removals = changes.flatMap((change) => change.removals);
  const own = [
    ...changes.flatMap((change) => change.edits),
    ...new Map(changes.flatMap(({ additions = [] }) => additions).map((item) => [JSON.stringify(item), item])).values(),
    ...removeBindings(text, removals.filter(({ onlyWhole }) => !onlyWhole)),
  ];
  // An unused import is only tidied away. It stays if another change edits it.
  const unused = removeBindings(text, removals.filter(({ onlyWhole }) => onlyWhole)).filter(
    (edit) => !own.some((other) => other.start < edit.end && edit.start < other.end),
  );
  const edits = tidyBlankLines(text, [...own, ...unused].sort((left, right) => left.start - right.start || left.end - right.end));
  edits.forEach((edit, index) => {
    const previous = edits[index - 1];
    if (previous && edit.start < previous.end) {
      throw new OverlappingEditsError();
    }
  });
  return edits;
}

export function applyEdits(text: string, edits: readonly TextEdit[]): string {
  let result = "";
  let position = 0;
  for (const edit of edits) {
    result += text.slice(position, edit.start) + edit.text;
    position = edit.end;
  }
  return result + text.slice(position);
}

export function applyChanges(text: string, changes: readonly Change[]): string {
  return applyEdits(text, combineChanges(text, changes));
}

/** Edits that turn the result of `applyEdits(text, edits)` back into `text`. */
export function invertEdits(text: string, edits: readonly TextEdit[]): TextEdit[] {
  let shift = 0;
  return edits.map((edit) => {
    const start = edit.start + shift;
    shift += edit.text.length - (edit.end - edit.start);
    return { start, end: start + edit.text.length, text: text.slice(edit.start, edit.end) };
  });
}

function removeBindings(text: string, removals: readonly BindingRemoval[]): TextEdit[] {
  const lists = new Map<number, { list: BindingRemoval; removed: Set<number> }>();
  for (const removal of removals) {
    const key = removal.elements[0]?.start ?? -1;
    const entry = lists.get(key) ?? { list: removal, removed: new Set<number>() };
    entry.removed.add(removal.index);
    lists.set(key, entry);
  }
  return [...lists.values()].flatMap(({ list, removed }) => {
    const { elements, whenEmpty } = list;
    if (removed.size === elements.length) {
      return [{ ...whenEmpty, end: endOfRemoval(text, whenEmpty.start, whenEmpty.end), text: "" }];
    }
    if (list.onlyWhole) {
      return [];
    }
    const edits: TextEdit[] = [];
    for (let index = 0; index < elements.length; index += 1) {
      if (!removed.has(index)) {
        continue;
      }
      const first = index;
      while (removed.has(index + 1)) {
        index += 1;
      }
      const next = elements[index + 1];
      const start = next ? elements[first]?.start : elements[first - 1]?.end;
      const end = next ? next.start : elements[index]?.end;
      if (start !== undefined && end !== undefined) {
        edits.push({ start, end, text: "" });
      }
    }
    return edits;
  });
}

/**
 * Lines that were removed together and had an empty line above and below would leave two
 * empty lines. The one below goes too.
 */
function tidyBlankLines(text: string, edits: TextEdit[]): TextEdit[] {
  const isLineStart = (position: number): boolean => position === 0 || text[position - 1] === "\n";
  const isWholeLines = (edit: TextEdit): boolean => edit.text === "" && edit.end > edit.start && isLineStart(edit.start) && isLineStart(edit.end);
  return edits.map((edit, index) => {
    const next = edits[index + 1];
    if (!isWholeLines(edit) || (next && isWholeLines(next) && next.start === edit.end)) {
      return edit;
    }
    let start = edit.start;
    for (let previous = index - 1; previous >= 0; previous -= 1) {
      const item = edits[previous];
      if (!item || !isWholeLines(item) || item.end !== start) {
        break;
      }
      start = item.start;
    }
    const above = start === 0 || /\n\r?\n$/.test(text.slice(Math.max(0, start - 3), start));
    const below = /^\r?\n/.exec(text.slice(edit.end, edit.end + 2))?.[0];
    const end = above && below ? edit.end + below.length : edit.end;
    return end !== edit.end && (!next || next.start >= end) ? { ...edit, end } : edit;
  });
}

/** A statement that had a line to itself takes the line with it. */
function endOfRemoval(text: string, start: number, end: number): number {
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const rest = /^[ \t]*(?:\r?\n|$)/.exec(text.slice(end, end + 200));
  return lineStart === start && rest ? end + rest[0].length : end;
}
