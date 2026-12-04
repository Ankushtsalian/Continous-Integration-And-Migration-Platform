import { realpath } from "node:fs/promises";
import path from "node:path";
import { createFolder, replaceFile } from "../../utils/atomicFile";
import { isWithin } from "../workspace/WorkspaceReader";
import { GUIDE_FILE, TASK_FOLDER } from "./answers";
import { LESSON_GUIDE } from "./lessonGuide";
import { CHECK_FILE, type TaskList } from "./claudeTasks";

export interface CheckProgram {
  /** Runs the check if the project uses a Node.js version that is too old for it. */
  readonly runtime: string;
  readonly script: string;
  readonly storage: string;
}

/**
 * The only files that CIMP creates in a project, and only when the developer asks for
 * a task list. The folder ignores itself in Git, and can be deleted at any time.
 */
export async function writeTaskFolder(workspaceRoot: string, tasks: TaskList, program: CheckProgram): Promise<void> {
  const root = await realpath(workspaceRoot);
  const folder = path.join(root, TASK_FOLDER);
  await createFolder(folder);
  const actual = await realpath(folder);
  if (actual !== folder && !isWithin(root, actual)) {
    throw new Error(`${TASK_FOLDER} is a link to a folder outside the workspace.`);
  }
  const write = (name: string, content: string): Promise<void> =>
    replaceFile(path.join(actual, name), Buffer.from(content), { mode: 0o644 });
  await write(".gitignore", "*\n");
  await write(CHECK_FILE, createCheckFile(program));
  await write(GUIDE_FILE, LESSON_GUIDE);
  await write(tasks.file, tasks.content);
}

/** Uses only syntax and functions that old Node.js versions have. */
function createCheckFile({ runtime, script, storage }: CheckProgram): string {
  return `// Written by CIMP. Compares the task list with the source code. Changes nothing and uses no network.
var spawnSync = require("child_process").spawnSync;
var path = require("path");
var isNew = Number(process.versions.node.split(".")[0]) >= 20;
var result = spawnSync(
  isNew ? process.execPath : ${JSON.stringify(runtime)},
  [${JSON.stringify(script)}, path.dirname(__dirname), process.argv[2] || "tasks.md", ${JSON.stringify(storage)}],
  { stdio: "inherit", env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: "1" }) }
);
if (result.error) {
  console.error("The check could not start. Create the task list again in CIMP. " + result.error.message);
}
process.exitCode = result.status === null ? 2 : result.status;
`;
}
