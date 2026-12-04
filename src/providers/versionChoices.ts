import semver from "semver";
import type { TargetAssessor } from "../core/version-management/TargetAssessor";
import type { MigrationSessionState } from "../models/migration";
import { evidenceLabel } from "../core/version-management/SourceVersionDetection";

export interface VersionChoice {
  readonly version: string;
  readonly description: string;
  readonly detail?: string;
}

/** Every release line in the catalog, newest first. The picker also accepts any typed version. */
export function buildTargetChoices(state: MigrationSessionState, assessor: TargetAssessor): VersionChoice[] {
  return [...assessor.catalog.lines].reverse().map((line) => {
    const installed = state.localRuntimes.runtimes
      .filter((runtime) => semver.satisfies(runtime.version.text, line.id))
      .map((runtime) => runtime.version.text);
    return {
      version: line.id,
      description: assessor.describeLine(line),
      ...(installed.length > 0 ? { detail: `Installed here: ${installed.join(", ")}` } : {}),
    };
  });
}

export function buildSourceChoices({ detection, localRuntimes }: MigrationSessionState): VersionChoice[] {
  return detection.suggestions.map((version) => {
    const declaredIn = detection.evidence.filter(
      (item) => item.inScope && item.role === "declaration" && item.spec.kind === "version" && item.spec.text === version.text,
    );
    const [first] = declaredIn;
    const installed = localRuntimes.runtimes.some((runtime) => runtime.version.text === version.text);
    return {
      version: version.text,
      description: first
        ? `Declared in ${evidenceLabel(first)}${declaredIn.length > 1 ? ` and ${declaredIn.length - 1} more` : ""}`
        : installed
          ? "Installed on this machine"
          : "Suggested by a declared version range",
    };
  });
}
