import { realpath } from "node:fs/promises";
import path from "node:path";
import { createFolder, removeFile, replaceFile } from "../../utils/atomicFile";
import { isWithin } from "../workspace/WorkspaceReader";
import { GUIDE_FILE, readTaskFile, reviewedFile, reviewedIds } from "./answers";
import { LESSON_GUIDE } from "./lessonGuide";
import { CHECK_FILE, type TaskList } from "./claudeTasks";

export interface CheckProgram {
  /** Runs the check if the project uses a Node.js version that is too old for it. */
  readonly runtime: string;
  readonly script: string;
  readonly storage: string;
  /** The Node.js of the target version, on which the check runs tests. Absent if it is not installed. */
  readonly testRuntime?: string;
}

/**
 * Writes the work for an assistant into the folder of the project in the team folder.
 * Nothing is written into the project itself.
 */
export async function writeTaskFolder(folder: string, workspaceRoot: string, tasks: TaskList, program: CheckProgram): Promise<void> {
  const root = await realpath(workspaceRoot);
  // The assistant changes the project, and must not take the task list for part of it.
  const inside = (candidate: string): boolean => isWithin(root, candidate) || candidate === root;
  const refusal = "The team folder is inside the project. Select a folder outside it.";
  if (inside(path.resolve(folder)) || inside(path.resolve(workspaceRoot, folder))) {
    throw new Error(refusal);
  }
  await createFolder(folder);
  // Checked again, because a link can lead into the project.
  const actual = await realpath(folder);
  if (inside(actual)) {
    throw new Error(refusal);
  }
  // Readable for the group, because the team folder itself decides who can open it.
  const write = (name: string, content: string): Promise<void> =>
    replaceFile(path.join(actual, name), Buffer.from(content), { mode: 0o664 });
  await write(CHECK_FILE, createCheckFile(program, root));
  await write(GUIDE_FILE, LESSON_GUIDE);
  await write(tasks.file, tasks.content);
}

/** Uses only syntax and functions that old Node.js versions have. */
function createCheckFile({ runtime, script, storage, testRuntime = "" }: CheckProgram, workspaceRoot: string): string {
  return `// Written by CIMP. Compares the task list with the source code, then runs the tests of changed files. Uses no network.
var spawnSync = require("child_process").spawnSync;
var path = require("path");
var isNew = Number(process.versions.node.split(".")[0]) >= 20;
var result = spawnSync(
  isNew ? process.execPath : ${JSON.stringify(runtime)},
  [${JSON.stringify(script)}, ${JSON.stringify(workspaceRoot)}, path.join(__dirname, process.argv[2] || "tasks.md"), ${JSON.stringify(storage)}, ${JSON.stringify(testRuntime)}],
  { stdio: "inherit", env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: "1" }) }
);
if (result.error) {
  console.error("The check could not start. Create the task list again in CIMP. " + result.error.message);
}
process.exitCode = result.status === null ? 2 : result.status;
`;
}

/**
 * Marks rules as reviewed by a person for one version pair, or opens them again.
 * Kept in the team folder, so that the team sees the same decisions.
 */
export async function writeReviewed(folder: string, versions: string, ruleIds: readonly string[], reopen: boolean): Promise<number> {
  const name = reviewedFile(versions);
  const before = (await readTaskFile(folder, name)) ?? "";
  const kept = new Set(reviewedIds(before));
  for (const id of ruleIds) {
    if (reopen) {
      kept.delete(id);
    } else {
      kept.add(id);
    }
  }
  const ids = [...kept].sort();
  const file = path.join(folder, name);
  if (ids.length === 0) {
    await removeFile(file);
    return 0;
  }
  const content = [
    `# ${versions}: ${ids.length === 1 ? "1 task" : `${ids.length} tasks`}`,
    "",
    "Reviewed by a person in the CIMP dashboard. CIMP reads this file; it is not a task list for an assistant.",
    "",
    ...ids.map((id, index) => `- [x] T${index + 1} \`${id.replace(/[`\s]/g, "")}\` (Reviewed by a person)`),
    "",
  ].join("\n");
  await createFolder(folder);
  await replaceFile(file, new TextEncoder().encode(content));
  return ids.length;
}
