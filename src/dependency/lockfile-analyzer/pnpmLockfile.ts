import { parseYaml } from "../../configuration/yaml";
import type { ResolvedPackage } from "../../models/projectMetadata";
import { asRecord, isRecord } from "../../utils/guards";
import { engineRange, nativeSignal } from "../packageFacts";

/** Reads pnpm lockfiles from version 5 on. Returns undefined when there is no package list. */
export function readPnpmLockfile(
  text: string,
  lockfilePath: string,
  directDependencies: ReadonlySet<string>,
): ResolvedPackage[] | undefined {
  const document = parseYaml(text).map(asRecord).find((item) => isRecord(item.packages));
  if (!document) {
    return undefined;
  }
  // Version 9 keeps dependency lists in `snapshots`, keyed with peer suffixes.
  const snapshots = new Map(
    Object.entries(asRecord(document.snapshots)).map(([key, value]) => [key.replace(/\(.*$/, ""), asRecord(value)]),
  );
  return Object.entries(asRecord(document.packages)).flatMap(([key, value]): ResolvedPackage[] => {
    // `/name@1.0.0(peer)`, `name@1.0.0` or, in version 5, `/name/1.0.0_peer`.
    const match = /^\/?((?:@[^/@]+\/)?[^/@]+)[@/](\d[^(_]*)/.exec(key);
    if (!match) {
      return []; // Git, file and link dependencies have no registry version.
    }
    const [, name = "", version = ""] = match;
    const entry = { ...asRecord(value), ...snapshots.get(`${name}@${version}`) };
    const engines = engineRange(asRecord(value).engines);
    const native = nativeSignal(name, entry, asRecord(value).requiresBuild === "true", lockfilePath);
    return [
      {
        name,
        version,
        // Approximate: an indirect copy with another version also matches by name.
        direct: directDependencies.has(name),
        ...(engines === undefined ? {} : { engines }),
        ...(native === undefined ? {} : { native }),
      },
    ];
  });
}
