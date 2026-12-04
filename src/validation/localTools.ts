import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { isWithin } from "../core/workspace/WorkspaceReader";

/** Finds a file of an installed package, from the project folder up to the workspace root. */
export async function findInstalled(root: string, projectRoot: string, ...segments: string[]): Promise<string | undefined> {
  let directory = path.join(root, projectRoot);
  while (isWithin(root, directory)) {
    const file = await resolveFile(path.join(directory, "node_modules", ...segments));
    // pnpm links packages. A link out of the workspace is not a project-local tool.
    if (file !== undefined && isWithin(root, file)) {
      return file;
    }
    if (directory === root) {
      break;
    }
    directory = path.dirname(directory);
  }
  return undefined;
}

/** The npm that came with a Node.js installation, so that nothing is taken from PATH. */
export async function findNpm(executable: string): Promise<string | undefined> {
  const directory = path.dirname(executable);
  for (const modules of [path.join(directory, "node_modules"), path.join(directory, "..", "lib", "node_modules")]) {
    const file = await resolveFile(path.join(modules, "npm", "bin", "npm-cli.js"));
    if (file !== undefined) {
      return file;
    }
  }
  return undefined;
}

async function resolveFile(candidate: string): Promise<string | undefined> {
  try {
    return (await stat(candidate)).isFile() ? await realpath(candidate) : undefined;
  } catch {
    // Not installed there.
    return undefined;
  }
}
