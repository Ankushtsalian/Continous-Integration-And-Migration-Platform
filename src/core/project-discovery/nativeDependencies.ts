import type { NativeDependency } from "../../models/projectMetadata";
import { asRecord, byText, isRecord } from "../../utils/guards";

/** Packages that exist to build or load compiled addons. */
const NATIVE_HELPERS: ReadonlySet<string> = new Set([
  "@mapbox/node-pre-gyp",
  "bindings",
  "cmake-js",
  "nan",
  "node-addon-api",
  "node-gyp",
  "node-gyp-build",
  "node-pre-gyp",
  "prebuild-install",
]);

/**
 * Reads npm lockfile v2/v3 `packages` entries. Returns undefined for other
 * formats, which is different from finding no native dependency.
 */
export function nativeDependenciesFromLockfile(
  lockfile: unknown,
  lockfilePath: string,
): NativeDependency[] | undefined {
  const { packages } = asRecord(lockfile);
  if (!isRecord(packages)) {
    return undefined;
  }
  const found = new Map<string, NativeDependency>();
  for (const [key, value] of Object.entries(packages)) {
    const marker = key.lastIndexOf("node_modules/");
    if (marker === -1) {
      continue; // The project itself or a workspace package.
    }
    const name = key.slice(marker + "node_modules/".length);
    const entry = asRecord(value);
    const helper = Object.keys({ ...asRecord(entry.dependencies), ...asRecord(entry.optionalDependencies) }).find(
      (dependency) => NATIVE_HELPERS.has(dependency),
    );
    if ((helper === undefined && entry.hasInstallScript !== true) || NATIVE_HELPERS.has(name)) {
      continue;
    }
    const version = typeof entry.version === "string" ? entry.version : undefined;
    found.set(`${name}@${version ?? ""}`, {
      name,
      ...(version === undefined ? {} : { version }),
      certainty: helper === undefined ? "possible" : "likely",
      evidence:
        helper === undefined ? `${lockfilePath}: runs an install script` : `${lockfilePath}: depends on ${helper}`,
    });
  }
  return [...found.values()].sort((left, right) => byText(left.name, right.name));
}
