import type { Finding } from "../../models/migrationPlan";
import type { ProjectMetadata } from "../../models/projectMetadata";

/** Work that only a package manager can do. CIMP prepares the command, and the developer starts it. */
export type PackageTask = "install" | "rebuild";

export const PACKAGE_TASK_COMMANDS: Readonly<Record<PackageTask, string>> = {
  install: "npm install",
  rebuild: "npm rebuild",
};

const NPM_LOCKFILE = /(?:^|\/)(?:package-lock|npm-shrinkwrap)\.json$/;

/** The task that resolves a finding, if there is one for this project. */
export function taskFor({ rule, status }: Finding, metadata: ProjectMetadata): PackageTask | undefined {
  const open = status === "affected" || status === "review";
  const task = { "old-npm-lockfile": "install", "native-addon": "rebuild" } as const;
  const kind = rule.detection.kind;
  return open && (kind === "old-npm-lockfile" || kind === "native-addon") && taskFolders(task[kind], metadata).length > 0
    ? task[kind]
    : undefined;
}

/** Workspace-relative folders in which the command has to run. */
export function taskFolders(task: PackageTask, { dependencies, files, analyzedPackages }: ProjectMetadata): string[] {
  const lockfiles = task === "install" ? dependencies.oldNpmLockfiles : files.lockfiles.filter((file) => NPM_LOCKFILE.test(file));
  return lockfiles
    .map((file) => file.slice(0, Math.max(0, file.lastIndexOf("/"))))
    .filter((folder) => analyzedPackages.includes(folder));
}
