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

/** Root-level files (CI, Docker) describe the analyzed package as well as its own files. */
export function isInScope(filePath: string, projectRoot: string, packageDirectories: readonly string[]): boolean {
  const owner = owningPackage(filePath, packageDirectories);
  return owner === "" || owner === projectRoot;
}

export function joinPath(directory: string, name: string): string {
  return directory === "" ? name : `${directory}/${name}`;
}
