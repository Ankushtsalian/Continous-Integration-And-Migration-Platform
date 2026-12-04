import type { ResolvedPackage } from "../models/projectMetadata";
import { asRecord } from "../utils/guards";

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

export function engineRange(engines: unknown): string | undefined {
  const { node } = asRecord(engines);
  return typeof node === "string" && node.trim() !== "" ? node : undefined;
}

/** Judges from metadata whether a package contains a native addon. */
export function nativeSignal(
  name: string,
  manifest: Record<string, unknown>,
  hasInstallScript: boolean,
  origin: string,
): ResolvedPackage["native"] {
  if (NATIVE_HELPERS.has(name)) {
    return undefined;
  }
  const helper = Object.keys({
    ...asRecord(manifest.dependencies),
    ...asRecord(manifest.optionalDependencies),
  }).find((dependency) => NATIVE_HELPERS.has(dependency));
  if (helper !== undefined) {
    return { certainty: "likely", evidence: `${origin}: depends on ${helper}` };
  }
  return hasInstallScript ? { certainty: "possible", evidence: `${origin}: runs an install script` } : undefined;
}
