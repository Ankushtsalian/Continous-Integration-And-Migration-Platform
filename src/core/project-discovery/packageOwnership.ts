/** Packages in these folders are test data or samples. Changing them could break what they are for. */
const SAMPLE_FOLDER = /^(?:tests?|__tests__|specs?|fixtures|__fixtures__|examples?|samples?|templates?|vendor)$/i;

/** The nearest ancestor directory that has a package.json, or "" for the root. */
export function owningPackage(filePath: string, packageDirectories: readonly string[]): string {
  let owner = "";
  for (const directory of packageDirectories) {
    if (directory.length > owner.length && filePath.startsWith(`${directory}/`)) {
      owner = directory;
    }
  }
  return owner;
}

/** Every package of the workspace except samples and test data. */
export function choosePackages(packageDirectories: readonly string[]): readonly string[] {
  const own = packageDirectories.filter((directory) => !directory.split("/").some((name) => SAMPLE_FOLDER.test(name)));
  return own.length > 0 ? own : packageDirectories;
}

/** Root-level files (CI, Docker) describe every package. */
export function isInScope(
  filePath: string,
  analyzedPackages: readonly string[],
  packageDirectories: readonly string[],
): boolean {
  const owner = owningPackage(filePath, packageDirectories);
  return owner === "" || analyzedPackages.includes(owner);
}

export function joinPath(directory: string, name: string): string {
  return directory === "" ? name : `${directory}/${name}`;
}
