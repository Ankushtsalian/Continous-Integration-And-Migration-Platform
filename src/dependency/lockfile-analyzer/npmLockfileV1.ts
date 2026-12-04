import { asRecord, isRecord } from "../../utils/guards";

export interface LockedPackage {
  readonly name: string;
  readonly version: string;
  readonly direct: boolean;
  /** npm skips optional packages that do not fit the machine. */
  readonly optional: boolean;
  /** Folder of the package, relative to the lockfile. */
  readonly directory: string;
}

/**
 * Lists the packages of an npm 5 or 6 lockfile. It has names and versions only, so
 * everything else has to come from the installed packages.
 */
export function readNpmLockfileV1(
  lockfile: unknown,
  directDependencies: ReadonlySet<string>,
): LockedPackage[] | undefined {
  const { packages, dependencies } = asRecord(lockfile);
  if (isRecord(packages) || !isRecord(dependencies) || Object.keys(dependencies).length === 0) {
    return undefined;
  }
  const result: LockedPackage[] = [];
  const visit = (entries: Record<string, unknown>, parent: string): void => {
    for (const [name, value] of Object.entries(entries)) {
      const entry = asRecord(value);
      const directory = `${parent}node_modules/${name}`;
      if (typeof entry.version === "string") {
        result.push({
          name,
          version: entry.version,
          direct: parent === "" && directDependencies.has(name),
          optional: entry.optional === true,
          directory,
        });
      }
      visit(asRecord(entry.dependencies), `${directory}/`);
    }
  };
  visit(dependencies, "");
  return result;
}
