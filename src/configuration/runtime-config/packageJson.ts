import type { EvidenceSource, VersionDeclaration } from "../../models/versionEvidence";
import { asRecord, isRecord } from "../../utils/guards";
import { ConfigParseError, type ParsedConfig } from "../parsedConfig";

export function parseManifest(text: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // The SyntaxError is dropped on purpose: its message quotes the file.
    throw new ConfigParseError("invalid JSON");
  }
  if (!isRecord(parsed)) {
    throw new ConfigParseError("the top-level value is not an object");
  }
  return parsed;
}

export function parsePackageJson(text: string): ParsedConfig {
  const manifest = parseManifest(text);
  const declarations: VersionDeclaration[] = [];
  const add = (
    source: EvidenceSource,
    location: string,
    value: unknown,
    role: VersionDeclaration["role"] = "declaration",
  ): void => {
    if (typeof value === "string" && value.trim() !== "") {
      declarations.push({ source, role, location, values: [value] });
    }
  };

  add("engines", "engines.node", asRecord(manifest.engines).node);
  add("volta", "volta.node", asRecord(manifest.volta).node);

  const runtime = asRecord(manifest.devEngines).runtime;
  for (const entry of Array.isArray(runtime) ? runtime : [runtime]) {
    if (asRecord(entry).name === "node") {
      add("dev-engines", "devEngines.runtime", asRecord(entry).version);
    }
  }

  for (const section of ["devDependencies", "dependencies"]) {
    add("types-node", `${section}.@types/node`, asRecord(manifest[section])["@types/node"], "hint");
  }
  return { declarations, notes: [] };
}
