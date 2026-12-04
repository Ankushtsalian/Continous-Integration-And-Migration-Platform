import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import type { TaskAnswer, TaskAnswers } from "../../models/taskAnswer";
import { errorCode } from "../../utils/guards";
import { WorkspaceAccessError } from "../workspace/WorkspaceReader";
import type { WorkspaceFiles } from "../contracts";

export const TASK_FOLDER = ".cimp";
export const GUIDE_FILE = "lessons.md";
/** Reusable fixes that the assistant writes down. See `readLessons`. */
export const LEARNED_FILE = "learned.json";
const LIST = /^tasks(?:-[\w.-]+)?\.md$/;
const HEADING = /^# (Node\.js .+?): \d+ tasks?$/m;
const ANSWER = /^- \[([xX!])\] T\d+ `([^`]+)`(.*)$/gm;
const MAX_NOTE = 200;

/** Answers of earlier task lists. They are kept in the project, next to the lists. */
export async function readAnswers(files: WorkspaceFiles, sourceFiles: readonly string[]): Promise<TaskAnswers> {
  const folder = path.join(files.root, TASK_FOLDER);
  const lists: { text: string; writtenAt: number }[] = [];
  for (const name of (await namesIn(folder)).filter((item) => LIST.test(item))) {
    const text = await readIfPresent(files, name);
    const writtenAt = await changedAt(path.join(folder, name));
    if (text !== undefined && writtenAt !== undefined) {
      lists.push({ text, writtenAt });
    }
  }
  if (lists.length === 0) {
    return new Map();
  }
  const times = await Promise.all(
    sourceFiles.map(async (file) => ({ file, time: (await changedAt(path.join(files.root, file))) ?? 0 })),
  );
  const answers = new Map<string, TaskAnswer>();
  // Newer answers replace older ones.
  for (const { text, writtenAt } of lists.sort((left, right) => left.writtenAt - right.writtenAt)) {
    const versions = HEADING.exec(text)?.[1];
    if (versions === undefined) {
      continue;
    }
    const changedFiles = times.filter(({ time }) => time > writtenAt).map(({ file }) => file);
    for (const [, box, id, rest] of text.matchAll(ANSWER)) {
      if (id !== undefined) {
        const note = noteIn(rest ?? "");
        answers.set(id, { mark: box === "!" ? "person" : "done", versions, changedFiles, ...(note === "" ? {} : { note }) });
      }
    }
  }
  return answers;
}

/** The text of a file in the task folder. */
export async function readIfPresent(files: WorkspaceFiles, name: string): Promise<string | undefined> {
  try {
    return await files.readText(`${TASK_FOLDER}/${name}`);
  } catch (error) {
    if (error instanceof WorkspaceAccessError && errorCode(error.cause) === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

/** The words in parentheses after the id. They can contain parentheses themselves. */
function noteIn(text: string): string {
  const rest = text.trimStart();
  if (!rest.startsWith("(")) {
    return "";
  }
  let depth = 0;
  for (let index = 0; index < rest.length; index += 1) {
    depth += rest[index] === "(" ? 1 : rest[index] === ")" ? -1 : 0;
    if (depth === 0) {
      return rest.slice(1, index).trim().slice(0, MAX_NOTE);
    }
  }
  return "";
}

async function namesIn(folder: string): Promise<string[]> {
  try {
    return await readdir(folder);
  } catch (error) {
    if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") {
      return [];
    }
    throw error;
  }
}

async function changedAt(file: string): Promise<number | undefined> {
  try {
    return (await stat(file)).mtimeMs;
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}
