import { isDeepStrictEqual } from "node:util";
import type { RuntimeConfigKind } from "../models/projectMetadata";
import type { VersionDeclaration, VersionPosition } from "../models/versionEvidence";
import { ConfigParseError } from "./parsedConfig";
import { parseRuntimeConfig } from "./parseRuntimeConfig";

const VERSION_TEXT = /^[~^]?\d+(?:\.\d+){0,2}$/;
/** Nothing declares these versions, so a change is easy to recognize. */
const PROBE = [9971, 9972, 9973];

/**
 * Finds where a file states each version, so that only these characters change.
 * A candidate counts only if replacing it and parsing the file again changes the
 * declaration as intended and nothing else. Comments, similar numbers and values
 * that the parser computes therefore cannot be hit by mistake.
 *
 * `texts` holds the normalized version of each declaration, or undefined if there
 * is nothing to locate. The result has the same order.
 */
export function locateVersions(
  kind: RuntimeConfigKind,
  text: string,
  declarations: readonly VersionDeclaration[],
  texts: readonly (string | undefined)[],
): (VersionPosition | undefined)[] {
  const found = declarations.map((): VersionPosition[] => []);
  for (const version of new Set(texts)) {
    if (version === undefined || !VERSION_TEXT.test(version)) {
      continue;
    }
    const probe = version.replace(/\d+/g, createProbe());
    for (const match of text.matchAll(occurrences(version))) {
      const start = match.index;
      const end = start + version.length;
      const changed = declarations.flatMap((_, index) => (texts[index] === version ? [index] : []));
      const affected = affectedBy(kind, text.slice(0, start) + probe + text.slice(end), declarations, version, probe);
      if (!affected || affected.length === 0 || affected.some((index) => !changed.includes(index))) {
        continue;
      }
      const position: VersionPosition = {
        start,
        end,
        line: text.slice(0, start).split("\n").length,
        declarations: affected,
        // `node-version: 22.10` without quotes means the number 22.1.
        plainNumber: /[\s[,]$/.test(text.slice(0, start)) && /^(?:[\s,\]#]|$)/.test(text.slice(end)),
      };
      affected.forEach((index) => found[index]?.push(position));
    }
  }
  // Two places that both decide one declaration are not a single edit.
  return found.map((positions) => (positions.length === 1 && !hasDigest(text, positions[0]) ? positions[0] : undefined));
}

function affectedBy(
  kind: RuntimeConfigKind,
  text: string,
  declarations: readonly VersionDeclaration[],
  version: string,
  probe: string,
): number[] | undefined {
  let after: readonly VersionDeclaration[];
  try {
    after = parseRuntimeConfig(kind, text).declarations;
  } catch (error) {
    if (error instanceof ConfigParseError) {
      return undefined;
    }
    throw error;
  }
  if (after.length !== declarations.length) {
    return undefined;
  }
  const affected: number[] = [];
  for (const [index, before] of declarations.entries()) {
    if (isDeepStrictEqual(before, after[index])) {
      continue;
    }
    const [value = ""] = before.values;
    const expected = [...value.matchAll(occurrences(version))].map(
      ({ index: at }) => value.slice(0, at) + probe + value.slice(at + version.length),
    );
    const result = after[index];
    if (
      before.values.length !== 1 ||
      !result ||
      !isDeepStrictEqual({ ...before, values: [] }, { ...result, values: [] }) ||
      !expected.some((item) => isDeepStrictEqual(result.values, [item]))
    ) {
      return undefined;
    }
    affected.push(index);
  }
  return affected;
}

function occurrences(version: string): RegExp {
  return new RegExp(`(?<![\\d.])${version.replace(/[.^]/g, "\\$&")}(?!\\d|\\.\\d)`, "g");
}

function createProbe(): () => string {
  let index = 0;
  return () => String(PROBE[index++]);
}

/** Docker ignores the tag when a digest follows, so a new tag alone would have no effect. */
function hasDigest(text: string, position: VersionPosition | undefined): boolean {
  return position !== undefined && /^[^\s"']*@sha256:/.test(text.slice(position.end));
}
