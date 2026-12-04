import type { ResolvedPackage } from "../../models/projectMetadata";
import { asRecord, isRecord } from "../../utils/guards";
import { engineRange, nativeSignal } from "../packageFacts";

/** Reads npm lockfile v2 and v3. Returns undefined for version 1, which has no usable metadata. */
export function readNpmLockfile(
  lockfile: unknown,
  lockfilePath: string,
  directDependencies: ReadonlySet<string>,
): ResolvedPackage[] | undefined {
  const { packages } = asRecord(lockfile);
  if (!isRecord(packages)) {
    return undefined;
  }
  return Object.entries(packages).flatMap(([key, value]): ResolvedPackage[] => {
    const entry = asRecord(value);
    const marker = key.lastIndexOf("node_modules/");
    if (marker === -1 || entry.link === true || typeof entry.version !== "string") {
      return []; // The project itself or a workspace package.
    }
    const name = key.slice(marker + "node_modules/".length);
    const engines = engineRange(entry.engines);
    const native = nativeSignal(name, entry, entry.hasInstallScript === true, lockfilePath);
    return [
      {
        name,
        version: entry.version,
        direct: marker === 0 && directDependencies.has(name),
        ...(engines === undefined ? {} : { engines }),
        ...(native === undefined ? {} : { native }),
      },
    ];
  });
}
