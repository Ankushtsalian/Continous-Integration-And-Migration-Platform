import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { TaskAnswer, TaskAnswers } from "../../models/taskAnswer";
import { errorCode } from "../../utils/guards";
import { hashText } from "../../utils/hash";

/** The folder of the team folder that has one folder for each project. */
export const PROJECTS_FOLDER = "projects";
export const GUIDE_FILE = "lessons.md";
/** Reusable fixes that the assistant writes down. See `readLessons`. */
export const LEARNED_FILE = "learned.json";
const LIST = /^tasks(?:-[\w.-]+)?\.md$/;
const HEADING = /^# (Node\.js .+?): \d+ tasks?$/m;
const ANSWER = /^- \[([xX!])\] T\d+ `([^`]+)`(.*)$/gm;
const MAX_NOTE = 200;
/** Somebody else can write into the team folder, so its files are not trusted to be small. */
const MAX_BYTES = 2_000_000;
/** The prompt names the folder. A shell or a link would change these characters. */
const UNSAFE = /["$`%!\p{Cc}]/u;

export class HandoverFolderError extends Error {}

/**
 * Where the work for an assistant lives: a folder of the team folder for each project,
 * so that nothing is added to the project. The path of the project tells projects with
 * the same name apart.
 */
export function handoverFolder(teamFolder: string, workspaceRoot: string): string {
  if (UNSAFE.test(teamFolder)) {
    throw new HandoverFolderError('The path of the team folder has a character that a shell changes: " $ ` % or !. Select a folder without them.');
  }
  const name = path.basename(workspaceRoot).replace(/[^\w.-]+/g, "_").replace(/^\.+/, "").slice(0, 60) || "project";
  const key = hashText(path.resolve(workspaceRoot).toLowerCase()).slice(0, 8);
  return path.join(teamFolder, PROJECTS_FOLDER, `${name}-${key}`);
}

/** A path as the assistant reads it in the task list: with forward slashes on every system. */
export function shownPath(file: string): string {
  return file.replaceAll("\\", "/");
}

/** Answers of earlier task lists. They are kept in the team folder, next to the lists. */
export async function readAnswers(folder: string | undefined, workspaceRoot: string, sourceFiles: readonly string[]): Promise<TaskAnswers> {
  if (folder === undefined) {
    return new Map();
  }
  const lists: { text: string; writtenAt: number }[] = [];
  for (const name of (await namesIn(folder)).filter((item) => LIST.test(item))) {
    const text = await readTaskFile(folder, name);
    const writtenAt = await changedAt(path.join(folder, name));
    if (text !== undefined && writtenAt !== undefined) {
      lists.push({ text, writtenAt });
    }
  }
  if (lists.length === 0) {
    return new Map();
  }
  const times = await Promise.all(
    sourceFiles.map(async (file) => ({ file, time: (await changedAt(path.join(workspaceRoot, file))) ?? 0 })),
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

/** The text of a file in the folder of a project, or undefined if there is none. */
export async function readTaskFile(folder: string, name: string): Promise<string | undefined> {
  const file = path.join(folder, name);
  try {
    const information = await stat(file);
    if (!information.isFile() || information.size > MAX_BYTES) {
      throw new HandoverFolderError(`${name} in the team folder is not a file of at most ${MAX_BYTES / 1_000_000} MB.`);
    }
    return (await readFile(file, "utf8")).replace(/^﻿/, "");
  } catch (error) {
    if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") {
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
    // A team folder that is not synchronized yet has no answers.
    if (["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(errorCode(error))) {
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
