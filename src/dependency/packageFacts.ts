import semver from "semver";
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

/**
 * Packages whose install script has nothing to do with the Node.js ABI. esbuild is a
 * separate program, fsevents 2 uses the stable Node-API, and core-js prints a message.
 */
const ABI_INDEPENDENT: Readonly<Record<string, string>> = {
  "core-js": "*",
  "core-js-pure": "*",
  esbuild: "*",
  fsevents: ">=2.0.0",
};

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
  const independent = Object.hasOwn(ABI_INDEPENDENT, name) ? ABI_INDEPENDENT[name] : undefined;
  if (
    NATIVE_HELPERS.has(name) ||
    (independent !== undefined && typeof manifest.version === "string" && semver.satisfies(manifest.version, independent))
  ) {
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
