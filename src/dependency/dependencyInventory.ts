import { ConfigParseError } from "../configuration/parsedConfig";
import { parseManifest } from "../configuration/runtime-config/packageJson";
import type { WorkspaceFiles } from "../core/contracts";
import { WorkspaceAccessError } from "../core/workspace/WorkspaceReader";
import type { DependencyInventory, ResolvedPackage } from "../models/projectMetadata";
import { asRecord } from "../utils/guards";
import { readNpmLockfile } from "./lockfile-analyzer/npmLockfile";
import { readPnpmLockfile } from "./lockfile-analyzer/pnpmLockfile";
import { engineRange, nativeSignal } from "./packageFacts";

const MAX_LOCKFILE_BYTES = 20_000_000;
/** In the order in which npm prefers them. */
const READABLE_LOCKFILES = ["npm-shrinkwrap.json", "package-lock.json", "pnpm-lock.yaml"];

interface InventoryRequest {
  readonly projectRoot: string;
  readonly lockfiles: readonly string[];
  readonly directDependencies: ReadonlySet<string>;
}

/**
 * Lists installed packages from a lockfile. When there is none that can be read,
 * falls back to the manifests of direct dependencies in node_modules.
 */
export async function readDependencyInventory(
  files: WorkspaceFiles,
  { projectRoot, lockfiles, directDependencies }: InventoryRequest,
  warnings: string[],
  signal?: AbortSignal,
): Promise<DependencyInventory> {
  const directories = projectRoot === "" ? [""] : [`${projectRoot}/`, ""];
  const lockfile = directories
    .flatMap((directory) => READABLE_LOCKFILES.map((name) => `${directory}${name}`))
    .find((candidate) => lockfiles.includes(candidate));
  if (lockfile !== undefined) {
    const packages = await readLockfile(files, lockfile, directDependencies, warnings);
    if (packages) {
      return { source: "lockfile", file: lockfile, complete: true, packages };
    }
  }
  if (directDependencies.size === 0) {
    return { source: "none", complete: lockfiles.length === 0, packages: [] };
  }

  const prefix = directories[0] ?? "";
  const packages: ResolvedPackage[] = [];
  for (const name of directDependencies) {
    signal?.throwIfAborted();
    const manifest = await readInstalledManifest(files, `${prefix}node_modules/${name}/package.json`);
    if (manifest && typeof manifest.version === "string") {
      const engines = engineRange(manifest.engines);
      const scripts = asRecord(manifest.scripts);
      const native = nativeSignal(
        name,
        manifest,
        ["preinstall", "install", "postinstall"].some((script) => script in scripts),
        "node_modules",
      );
      packages.push({
        name,
        version: manifest.version,
        direct: true,
        ...(engines === undefined ? {} : { engines }),
        ...(native === undefined ? {} : { native }),
      });
    }
  }
  warnings.push(
    packages.length > 0
      ? `Only ${packages.length} of ${directDependencies.size} direct dependencies could be checked, from node_modules. Indirect dependencies were not checked.`
      : "Dependencies were not checked: there is no readable npm or pnpm lockfile and no installed package metadata.",
  );
  return { source: packages.length > 0 ? "installed-packages" : "none", complete: false, packages };
}

async function readLockfile(
  files: WorkspaceFiles,
  lockfile: string,
  directDependencies: ReadonlySet<string>,
  warnings: string[],
): Promise<ResolvedPackage[] | undefined> {
  try {
    const text = await files.readText(lockfile, MAX_LOCKFILE_BYTES);
    const packages = lockfile.endsWith(".json")
      ? readNpmLockfile(parseManifest(text), lockfile, directDependencies)
      : readPnpmLockfile(text, lockfile, directDependencies);
    if (!packages) {
      warnings.push(`${lockfile} uses a format without package details, such as npm lockfile version 1.`);
    }
    return packages;
  } catch (error) {
    if (!(error instanceof ConfigParseError || error instanceof WorkspaceAccessError)) {
      throw error;
    }
    warnings.push(`${lockfile} was skipped: ${error.message.replace(/\.$/, "")}.`);
    return undefined;
  }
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
