import path from "node:path";
import type { MigrationSessionState } from "../../models/migration";
import type { MigrationPlan } from "../../models/migrationPlan";
import { byText, unique } from "../../utils/guards";
import { isWithin } from "../workspace/WorkspaceReader";

export interface PathScan {
  /** Relative to the workspace, with forward slashes. Empty for the whole project. */
  readonly path: string;
  /** Files under the path that CIMP analyzes. */
  readonly files: readonly string[];
  readonly skippedFiles: readonly { readonly file: string; readonly reason: string }[];
  /** The same state with only the findings and changes of these files. */
  readonly state: MigrationSessionState;
}

/**
 * Turns what a developer typed or pasted into a path relative to the root. Accepts absolute
 * paths, quotes, and a position such as `a.js:12:3`. Undefined if it is outside the root.
 */
export function toScanPath(root: string, input: string): string | undefined {
  const text = input
    .trim()
    .replace(/^(["'])(.*)\1$/, "$2")
    .replace(/:\d+(?::\d+)?$/, "");
  const absolute = path.resolve(root, text);
  return isWithin(root, absolute) ? path.relative(root, absolute).replaceAll(path.sep, "/") : undefined;
}

/** Limits the current results to one file or folder. Reads no files. */
export function scanPath(state: MigrationSessionState, requested: string): PathScan {
  const { files: inventory } = state.metadata;
  const known = unique([
    ...inventory.sourceFiles,
    ...inventory.runtimeConfigFiles.map((file) => file.path),
    ...inventory.lockfiles,
  ]).sort(byText);
  const scanned = findSpelling(known, requested);
  const isIncluded = ({ file }: { readonly file?: string }): boolean => file !== undefined && contains(scanned, file);
  const { planning } = state;
  return {
    path: scanned,
    files: known.filter((file) => contains(scanned, file)),
    skippedFiles: state.sourceCode.skippedFiles.filter(isIncluded),
    state: {
      ...state,
      codeChanges: state.codeChanges.filter(({ change }) => isIncluded(change)),
      configurationChanges: state.configurationChanges.filter(({ change }) => isIncluded(change)),
      planning:
        planning.status === "ready"
          ? {
              ...planning,
              plans: {
                direct: limitPlan(planning.plans.direct, isIncluded),
                sequential: limitPlan(planning.plans.sequential, isIncluded),
              },
            }
          : planning,
    },
  };
}

/** Findings without a place and packages belong to the whole project, so they are left out. */
function limitPlan(plan: MigrationPlan, isIncluded: (place: { readonly file?: string }) => boolean): MigrationPlan {
  return {
    ...plan,
    stages: plan.stages.map(({ dependencies: _, ...stage }) => ({
      ...stage,
      configurationChanges: stage.configurationChanges.filter(isIncluded),
      findings: stage.findings
        .map((finding) => ({
          ...finding,
          evidence: finding.evidence.filter(isIncluded),
          ...(finding.usages ? { usages: finding.usages.filter(isIncluded) } : {}),
        }))
        .filter(({ evidence, usages = [] }) => evidence.length + usages.length > 0),
    })),
  };
}

/** Both paths are relative to the workspace. */
export function contains(scanned: string, file: string): boolean {
  return scanned === "" || file === scanned || file.startsWith(`${scanned}/`);
}

/** Windows and macOS accept any case, but the paths of the analysis are spelled as on disk. */
function findSpelling(known: readonly string[], requested: string): string {
  if (known.some((file) => contains(requested, file))) {
    return requested;
  }
  const other = known.find((file) => contains(requested.toLowerCase(), file.toLowerCase()));
  return other === undefined ? requested : other.slice(0, requested.length);
}
