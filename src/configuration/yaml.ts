import { parseAllDocuments } from "yaml";
import { isRecord } from "../utils/guards";
import { ConfigParseError } from "./parsedConfig";

/**
 * Parses YAML with every scalar kept as text. This matters for versions: normal
 * YAML rules would turn an unquoted `18.10` into the number 18.1.
 */
export function parseYaml(text: string): unknown[] {
  // `logLevel: "silent"` keeps the library from printing source excerpts.
  const documents = parseAllDocuments(text, { schema: "failsafe", merge: true, logLevel: "silent" });
  return [...documents].map((document) => {
    const [error] = document.errors;
    if (error) {
      const line = error.linePos?.[0].line;
      throw new ConfigParseError(`invalid YAML${line === undefined ? "" : ` near line ${line}`}`);
    }
    try {
      return document.toJS() as unknown;
    } catch (cause) {
      // Raised for unresolvable or excessive aliases.
      throw new ConfigParseError("YAML aliases cannot be expanded", { cause });
    }
  });
}

export function childPath(parent: string, key: string | number): string {
  if (typeof key === "number") {
    return `${parent}[${key}]`;
  }
  return parent === "" ? key : `${parent}.${key}`;
}

/** Visits every mapping in a parsed document, parents first. */
export function visitRecords(
  value: unknown,
  visit: (record: Record<string, unknown>, location: string) => void,
  location = "",
): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => visitRecords(item, visit, childPath(location, index)));
  } else if (isRecord(value)) {
    visit(value, location);
    for (const [key, child] of Object.entries(value)) {
      visitRecords(child, visit, childPath(location, key));
    }
  }
}

export function scalar(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

export function scalars(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value]).flatMap((item) => scalar(item) ?? []);
}
