import type { VersionDeclaration } from "../models/versionEvidence";

export interface ParsedConfig {
  readonly declarations: readonly VersionDeclaration[];
  /** Things the parser saw but could not turn into evidence. */
  readonly notes: readonly string[];
}

/** Thrown for malformed files. Messages never quote file content. */
export class ConfigParseError extends Error {
  public constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ConfigParseError";
  }
}
