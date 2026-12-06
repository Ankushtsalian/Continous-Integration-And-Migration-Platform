import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { TaskAnswer, TaskAnswers } from "../../models/taskAnswer";
import { errorCode } from "../../utils/guards";
import { hashBytes, hashText } from "../../utils/hash";

/** The folder of the team folder that has one folder for each project. */
export const PROJECTS_FOLDER = "projects";
export const GUIDE_FILE = "lessons.md";
/** Reusable fixes that the assistant writes down. See `readLessons`. */
export const LEARNED_FILE = "learned.json";
const LIST = /^tasks(?:-[\w.-]+)?\.md$/;
/** What a person closed in the dashboard. In the format of a task list, but never handed to an assistant. */
const REVIEWED = /^reviewed-[\w.-]+\.md$/;
const HEADING = /^# (Node\.js .+?): \d+ tasks?$/m;
const ANSWER = /^- \[([xX!])\] T\d+ `([^`]+)`(.*)$/gm;
const MAX_NOTE = 200;
/** Somebody else can write into the team folder, so its files are not trusted to be small. */
const MAX_BYTES = 2_000_000;
/** The prompt names the folder. A shell or a link would change these characters. */
const UNSAFE = /["$`%!\p{Cc}]/u;

export class HandoverFolderError extends Error {}

/**
 * What the source files contained when the check last said DONE, next to the task list.
 * Without it, any file saved after the list counts as changed, even if only a formatter or a
 * linter of the assistant touched it.
 */
export interface DoneSnapshot {
  readonly files: Readonly<Record<string, string>>;
}

export function doneFile(listName: string): string {
  return listName.replace(/.md$/, ".done.json");
}

/** The fingerprint of a source file, the same in the check and in CIMP. */
export async function fingerprint(file: string): Promise<string | undefined> {
  try {
    return hashBytes(await readFile(file));
  } catch (error) {
    if (["ENOENT", "EISDIR", "EACCES", "EPERM"].includes(errorCode(error))) {
      return undefined;
    }
    throw error;
  }
}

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
  const lists: { text: string; writtenAt: number; done?: DoneSnapshot; byPerson: boolean }[] = [];
  for (const name of (await namesIn(folder)).filter((item) => LIST.test(item) || REVIEWED.test(item))) {
    const text = await readTaskFile(folder, name);
    const writtenAt = await changedAt(path.join(folder, name));
    if (text !== undefined && writtenAt !== undefined) {
      const done = readSnapshot(await readTaskFile(folder, doneFile(name)));
      lists.push({ text, writtenAt, byPerson: REVIEWED.test(name), ...(done ? { done } : {}) });
    }
  }
  if (lists.length === 0) {
    return new Map();
  }
  const times = await Promise.all(
    sourceFiles.map(async (file) => ({ file, time: (await changedAt(path.join(workspaceRoot, file))) ?? 0 })),
  );
  const contents = new Map<string, Promise<string | undefined>>();
  const contentOf = (file: string): Promise<string | undefined> => {
    const known = contents.get(file) ?? fingerprint(path.join(workspaceRoot, file));
    contents.set(file, known);
    return known;
  };
  /** Compared with what the files contained at DONE, or else with the time of the list. */
  const changedSince = async (writtenAt: number, done: DoneSnapshot | undefined): Promise<string[]> => {
    const changed: string[] = [];
    for (const { file, time } of times) {
      const expected = done?.files[file];
      if (expected === undefined ? time > writtenAt : (await contentOf(file)) !== expected) {
        changed.push(file);
      }
    }
    return changed;
  };
  const answers = new Map<string, TaskAnswer[]>();
  // Newer answers come first, and replace older ones for the same versions.
  // A person's review is applied last: it closes an entry whatever an assistant said about it.
  const order = (list: (typeof lists)[number]): number => (list.byPerson ? Infinity : list.writtenAt);
  for (const list of lists.sort((left, right) => order(left) - order(right))) {
    const { text, writtenAt, done, byPerson } = list;
    const versions = HEADING.exec(text)?.[1];
    if (versions === undefined) {
      continue;
    }
    const changedFiles = byPerson ? [] : await changedSince(writtenAt, done);
    for (const [, box, id, rest] of text.matchAll(ANSWER)) {
      if (id !== undefined && !(byPerson && box === "!")) {
        const note = noteIn(rest ?? "");
        const mark = byPerson ? "reviewed" : box === "!" ? "person" : "done";
        const answer: TaskAnswer = { mark, versions, changedFiles, ...(note === "" ? {} : { note }) };
        answers.set(id, [answer, ...(answers.get(id) ?? []).filter((item) => item.versions !== versions)]);
      }
    }
  }
  return answers;
}

/** The ids that a person closed in a file of `reviewedFile`. */
export function reviewedIds(text: string): string[] {
  return [...text.matchAll(ANSWER)].flatMap(([, box, id]) => (box !== "!" && id !== undefined ? [id] : []));
}

/** The file in which a person closes entries for one version pair, such as `Node.js 14 to 24`. */
export function reviewedFile(versions: string): string {
  return `reviewed-${versions.replace(/^Node\.js /, "").replace(/ /g, "-").replace(/[^\w.-]/g, "_")}.md`;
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

function readSnapshot(text: string | undefined): DoneSnapshot | undefined {
  if (text === undefined) {
    return undefined;
  }
  try {
    const { files } = JSON.parse(text) as { files?: unknown };
    if (files && typeof files === "object" && Object.values(files).every((value) => typeof value === "string")) {
      return { files: files as Record<string, string> };
    }
  } catch {
    // Somebody else can write into the team folder. A broken snapshot counts as none.
  }
  return undefined;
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
