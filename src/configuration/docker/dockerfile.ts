import type { VersionDeclaration } from "../../models/versionEvidence";
import type { ParsedConfig } from "../parsedConfig";
import { expandVariables, imageDeclaration } from "./nodeImage";

export interface DockerInstruction {
  readonly keyword: string;
  readonly args: string;
  readonly line: number;
}

/** Splits a Dockerfile into logical instructions, joining continued lines. */
export function dockerInstructions(text: string): DockerInstruction[] {
  const lines = text.split(/\r?\n/);
  const escape = /^#\s*escape\s*=\s*`\s*$/im.test(lines.slice(0, 5).join("\n")) ? "`" : "\\";
  const instructions: DockerInstruction[] = [];
  let pending = "";
  let startLine = 0;

  lines.forEach((rawLine, index) => {
    const line = rawLine.trim();
    // Comments and blank lines are allowed inside a continued instruction.
    if (line === "" || line.startsWith("#")) {
      return;
    }
    if (pending === "") {
      startLine = index + 1;
    }
    if (line.endsWith(escape)) {
      pending += `${line.slice(0, -1)} `;
      return;
    }
    const match = /^([A-Za-z]+)\s+(.*)$/.exec(pending + line);
    pending = "";
    if (match) {
      instructions.push({ keyword: (match[1] ?? "").toUpperCase(), args: (match[2] ?? "").trim(), line: startLine });
    }
  });
  return instructions;
}

export function parseDockerfile(text: string): ParsedConfig {
  const declarations: VersionDeclaration[] = [];
  const notes: string[] = [];
  const globalArgs = new Map<string, string>();
  const stages = new Set<string>();
  let seenFrom = false;

  for (const { keyword, args, line } of dockerInstructions(text)) {
    if (keyword === "ARG" && !seenFrom) {
      // Only ARGs before the first FROM can be used in a FROM instruction.
      for (const match of args.matchAll(/([A-Za-z_]\w*)=(?:"([^"]*)"|'([^']*)'|(\S*))/g)) {
        globalArgs.set(match[1] ?? "", match[2] ?? match[3] ?? match[4] ?? "");
      }
      continue;
    }
    if (keyword !== "FROM") {
      continue;
    }
    seenFrom = true;
    const [image = "", as, stageName] = args.split(/\s+/).filter((token) => !token.startsWith("--"));
    const reference = expandVariables(image, (name) => globalArgs.get(name));
    const isEarlierStage = stages.has(reference.toLowerCase());
    if (as?.toLowerCase() === "as" && stageName) {
      stages.add(stageName.toLowerCase());
    }
    if (isEarlierStage) {
      continue;
    }

    const location = stageName ? `FROM (stage ${stageName})` : "FROM";
    const declaration = imageDeclaration("dockerfile", location, [reference], line);
    if (declaration) {
      declarations.push(declaration);
    } else if (reference.startsWith("<unset>")) {
      notes.push(`line ${line}: the base image comes from a variable with no default, so it could not be checked`);
    }
  }
  return { declarations, notes };
}
