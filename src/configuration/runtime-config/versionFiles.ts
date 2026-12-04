import type { EvidenceSource, VersionDeclaration } from "../../models/versionEvidence";
import type { ParsedConfig } from "../parsedConfig";

function contentLines(text: string): { value: string; line: number }[] {
  return text
    .split(/\r?\n/)
    .map((raw, index) => ({ value: raw.replace(/#.*$/, "").trim(), line: index + 1 }))
    .filter((entry) => entry.value !== "");
}

/** .nvmrc and .node-version hold one version on one line. */
export function parseVersionFile(
  source: Extract<EvidenceSource, "nvmrc" | "node-version-file">,
  text: string,
): ParsedConfig {
  const [entry, ...rest] = contentLines(text);
  if (!entry) {
    return { declarations: [], notes: ["the file is empty"] };
  }
  return {
    declarations: [{ source, role: "declaration", location: "content", line: entry.line, values: [entry.value] }],
    notes: rest.length > 0 ? ["only the first version line was used"] : [],
  };
}

/** .tool-versions (asdf, mise): `nodejs 20.11.1 18.19.0`, where later versions are fallbacks. */
export function parseToolVersions(text: string): ParsedConfig {
  const declarations = contentLines(text).flatMap(({ value, line }): VersionDeclaration[] => {
    const [tool = "", version] = value.split(/\s+/);
    return (tool === "nodejs" || tool === "node") && version
      ? [{ source: "tool-versions", role: "declaration", location: tool, line, values: [version] }]
      : [];
  });
  return { declarations, notes: [] };
}
