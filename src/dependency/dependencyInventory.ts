import semver from "semver";
import { ConfigParseError } from "../configuration/parsedConfig";
import { parseManifest } from "../configuration/runtime-config/packageJson";
import type { WorkspaceFiles } from "../core/contracts";
import { WorkspaceAccessError } from "../core/workspace/WorkspaceReader";
import type { DependencyInventory, ResolvedPackage } from "../models/projectMetadata";
import { asRecord } from "../utils/guards";
import { readNpmLockfile } from "./lockfile-analyzer/npmLockfile";
import { readNpmLockfileV1, type LockedPackage } from "./lockfile-analyzer/npmLockfileV1";
import { readPnpmLockfile } from "./lockfile-analyzer/pnpmLockfile";
import { engineRange, nativeSignal } from "./packageFacts";

const MAX_LOCKFILE_BYTES = 20_000_000;
const CONCURRENT_READS = 16;
/** In the order in which npm prefers them. */
const READABLE_LOCKFILES = ["npm-shrinkwrap.json", "package-lock.json", "pnpm-lock.yaml"];

interface InventoryRequest {
  /** Workspace-relative folders of the analyzed packages, with the dependencies that each one declares. */
  readonly packages: readonly { readonly directory: string; readonly dependencies: ReadonlySet<string> }[];
  readonly lockfiles: readonly string[];
}

/**
 * Lists installed packages from lockfiles. Where there is none that can be read,
 * falls back to the manifests of direct dependencies in node_modules.
 */
export async function readDependencyInventory(
  files: WorkspaceFiles,
  { packages, lockfiles }: InventoryRequest,
  warnings: string[],
  signal?: AbortSignal,
): Promise<DependencyInventory> {
  const inventories: DependencyInventory[] = [];
  const byLockfile = new Map<string, Set<string>>();
  const withoutLockfile: (typeof packages)[number][] = [];
  for (const item of packages) {
    const lockfile = findLockfile(item.directory, lockfiles);
    if (lockfile === undefined) {
      withoutLockfile.push(item);
    } else {
      // The packages of a workspace share one lockfile.
      const direct = byLockfile.get(lockfile) ?? new Set();
      item.dependencies.forEach((name) => direct.add(name));
      byLockfile.set(lockfile, direct);
    }
  }
  for (const [lockfile, direct] of byLockfile) {
    inventories.push(
      (await readLockfile(files, lockfile, direct, warnings, signal)) ??
        (await readInstalled(files, lockfile.slice(0, lockfile.lastIndexOf("/") + 1), direct, true, warnings, signal)),
    );
  }
  for (const { directory, dependencies } of withoutLockfile) {
    const prefix = directory === "" ? "" : `${directory}/`;
    const hasLockfile = lockfiles.some((file) => file.startsWith(prefix) && !file.slice(prefix.length).includes("/"));
    inventories.push(await readInstalled(files, prefix, dependencies, hasLockfile, warnings, signal));
  }
  return merge(inventories);
}

function findLockfile(directory: string, lockfiles: readonly string[]): string | undefined {
  return (directory === "" ? [""] : [`${directory}/`, ""])
    .flatMap((prefix) => READABLE_LOCKFILES.map((name) => `${prefix}${name}`))
    .find((candidate) => lockfiles.includes(candidate));
}

function merge(inventories: readonly DependencyInventory[]): DependencyInventory {
  const [first] = inventories;
  if (first && inventories.length === 1) {
    return first;
  }
  const known = inventories.filter((item) => item.source !== "none");
  return {
    source: known.find((item) => item.source === "lockfile")?.source ?? known[0]?.source ?? "none",
    complete: inventories.every((item) => item.complete),
    versionsComplete: inventories.every((item) => item.versionsComplete),
    files: known.flatMap((item) => item.files),
    packages: inventories.flatMap((item) => item.packages),
    oldNpmLockfiles: inventories.flatMap((item) => item.oldNpmLockfiles),
  };
}

async function readLockfile(
  files: WorkspaceFiles,
  lockfile: string,
  direct: ReadonlySet<string>,
  warnings: string[],
  signal: AbortSignal | undefined,
): Promise<DependencyInventory | undefined> {
  const base = { source: "lockfile", files: [lockfile], versionsComplete: true, oldNpmLockfiles: [] } as const;
  try {
    const text = await files.readText(lockfile, MAX_LOCKFILE_BYTES);
    if (!lockfile.endsWith(".json")) {
      const packages = readPnpmLockfile(text, lockfile, direct);
      return packages && { ...base, complete: true, packages };
    }
    const document = parseManifest(text);
    const packages = readNpmLockfile(document, lockfile, direct);
    if (packages) {
      return { ...base, complete: true, packages };
    }
    const locked = readNpmLockfileV1(document, direct);
    if (locked) {
      const { packages: described, missing } = await describeInstalled(files, lockfile, locked, signal);
      if (missing > 0) {
        warnings.push(
          `${lockfile} has npm lockfile version 1, which holds no package details, and ${missing} of ${locked.length} packages are not installed in that version. Run npm install to get a complete result.`,
        );
      }
      return { ...base, complete: missing === 0, packages: described, oldNpmLockfiles: [lockfile] };
    }
    warnings.push(`${lockfile} uses a format without package details, such as npm lockfile version 1.`);
  } catch (error) {
    if (!(error instanceof ConfigParseError || error instanceof WorkspaceAccessError)) {
      throw error;
    }
    warnings.push(`${lockfile} was skipped: ${error.message.replace(/\.$/, "")}.`);
  }
  return undefined;
}

/** Adds to the packages of an old lockfile what their installed manifests say. */
async function describeInstalled(
  files: WorkspaceFiles,
  lockfile: string,
  locked: readonly LockedPackage[],
  signal: AbortSignal | undefined,
): Promise<{ packages: ResolvedPackage[]; missing: number }> {
  const prefix = lockfile.slice(0, lockfile.lastIndexOf("/") + 1);
  const packages: ResolvedPackage[] = [];
  let missing = 0;
  for (let start = 0; start < locked.length; start += CONCURRENT_READS) {
    signal?.throwIfAborted();
    const batch = await Promise.all(
      locked.slice(start, start + CONCURRENT_READS).map(async (item) => ({
        item,
        manifest: await readInstalledManifest(files, `${prefix}${item.directory}/package.json`),
        buildsAddon: await exists(files, `${prefix}${item.directory}/binding.gyp`),
      })),
    );
    for (const { item, manifest, buildsAddon } of batch) {
      const { name, version, direct, optional } = item;
      // A locked address instead of a version can only be compared by what is installed.
      if (manifest && (manifest.version === version || semver.valid(version) === null)) {
        packages.push(describe(name, manifest, direct, buildsAddon));
        continue;
      }
      const native = optional ? nativeSignal(name, { version }, true, "Optional and not installed on this machine") : undefined;
      packages.push({ name, version, direct, ...(native === undefined ? {} : { native }) });
      missing += optional ? 0 : 1;
    }
  }
  return { packages, missing };
}

async function readInstalled(
  files: WorkspaceFiles,
  prefix: string,
  direct: ReadonlySet<string>,
  hasLockfile: boolean,
  warnings: string[],
  signal: AbortSignal | undefined,
): Promise<DependencyInventory> {
  const none = { source: "none", files: [], packages: [], oldNpmLockfiles: [] } as const;
  if (direct.size === 0) {
    return { ...none, complete: !hasLockfile, versionsComplete: !hasLockfile };
  }
  const packages: ResolvedPackage[] = [];
  for (const name of direct) {
    signal?.throwIfAborted();
    const manifest = await readInstalledManifest(files, `${prefix}node_modules/${name}/package.json`);
    if (manifest && typeof manifest.version === "string") {
      packages.push(describe(name, manifest, true, await exists(files, `${prefix}node_modules/${name}/binding.gyp`)));
    }
  }
  const where = prefix === "" ? "" : ` of ${prefix.slice(0, -1)}`;
  warnings.push(
    packages.length > 0
      ? `Only ${packages.length} of ${direct.size} direct dependencies${where} could be checked, from node_modules. Indirect dependencies were not checked.`
      : `Dependencies${where} were not checked: there is no readable npm or pnpm lockfile and no installed package metadata.`,
  );
  return packages.length > 0
    ? { source: "installed-packages", files: [], complete: false, versionsComplete: false, packages, oldNpmLockfiles: [] }
    : { ...none, complete: false, versionsComplete: false };
}

function describe(name: string, manifest: Record<string, unknown>, direct: boolean, buildsAddon: boolean): ResolvedPackage {
  const engines = engineRange(manifest.engines);
  const scripts = asRecord(manifest.scripts);
  const runsScript = buildsAddon || ["preinstall", "install", "postinstall"].some((script) => script in scripts);
  const native = nativeSignal(name, manifest, runsScript, "node_modules");
  return {
    name,
    version: typeof manifest.version === "string" ? manifest.version : "unknown",
    direct,
    ...(engines === undefined ? {} : { engines }),
    ...(native === undefined ? {} : { native }),
  };
}

/** A missing or linked package is normal here, and the caller reports the total. */
async function readInstalledManifest(
  files: WorkspaceFiles,
  path: string,
): Promise<Record<string, unknown> | undefined> {
  try {
    return parseManifest(await files.readText(path));
  } catch (error) {
    if (error instanceof ConfigParseError || error instanceof WorkspaceAccessError) {
      return undefined;
    }
    throw error;
  }
}

async function exists(files: WorkspaceFiles, path: string): Promise<boolean> {
  try {
    await files.readText(path);
    return true;
  } catch (error) {
    if (error instanceof WorkspaceAccessError) {
      return false;
    }
    throw error;
  }
}
