import { execFile } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** A OneDrive or SharePoint library that OneDrive keeps in a folder of this computer. */
export interface SyncedLibrary {
  /** Web address of the library, decoded, without a slash at the end. */
  readonly url: string;
  readonly folder: string;
}

export interface OneDriveLocations {
  /** OneDrive folders and synchronized libraries that exist on this computer. */
  readonly folders: readonly string[];
  readonly libraries: readonly SyncedLibrary[];
}

export interface OneDriveEnvironment {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly home: string;
  readonly platform: NodeJS.Platform;
  /** The output of `reg query <key> /s`, or "" if there is none. */
  readonly queryRegistry: (key: string) => Promise<string>;
}

const ACCOUNTS = "HKCU\\Software\\Microsoft\\OneDrive\\Accounts";
const LIBRARIES = "HKCU\\Software\\SyncEngines\\Providers\\OneDrive";

/**
 * Reads only what OneDrive itself wrote on this computer. CIMP uses no network: OneDrive moves
 * the files, and the browser opens a link.
 */
export function systemOneDriveEnvironment(): OneDriveEnvironment {
  return {
    env: process.env,
    home: os.homedir(),
    platform: process.platform,
    queryRegistry: async (key) => {
      try {
        // The full path, so that no other program named reg runs.
        const reg = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe");
        const { stdout } = await execFileAsync(reg, ["query", key, "/s"], { timeout: 5_000, maxBuffer: 1_000_000, windowsHide: true });
        return stdout;
      } catch {
        return "";
      }
    },
  };
}

/** `reg query /s` output: each key with its values. */
export function parseRegistry(text: string): Map<string, Record<string, string>> {
  const keys = new Map<string, Record<string, string>>();
  let current: Record<string, string> | undefined;
  for (const line of text.split(/\r?\n/)) {
    if (/^HKEY_/.test(line)) {
      current = {};
      keys.set(line.trim(), current);
      continue;
    }
    const value = /^ {4}(.+?) {4}REG_\w+(?: {4}(.*))?$/.exec(line);
    if (current && value) {
      current[value[1]!] = (value[2] ?? "").trim();
    }
  }
  return keys;
}

/** Finds the OneDrive folders of this computer. Folders that do not exist are left out. */
export async function findOneDrive(environment: OneDriveEnvironment): Promise<OneDriveLocations> {
  const folders = ["OneDriveCommercial", "OneDrive", "OneDriveConsumer"].map((name) => environment.env[name]);
  const libraries: SyncedLibrary[] = [];
  if (environment.platform === "win32") {
    const [accounts, synced] = await Promise.all([environment.queryRegistry(ACCOUNTS), environment.queryRegistry(LIBRARIES)]);
    for (const values of parseRegistry(accounts).values()) {
      folders.push(values.UserFolder);
    }
    for (const values of parseRegistry(synced).values()) {
      const { MountPoint: folder, UrlNamespace: namespace, CID: cid } = values;
      if (folder && namespace) {
        folders.push(folder);
        // A personal OneDrive has the account number after the address.
        const url = /^https:\/\/d\.docs\.live\.net\/?$/i.test(namespace) && cid ? `${namespace.replace(/\/$/, "")}/${cid}` : namespace;
        libraries.push({ url: decode(url).replace(/\/+$/, ""), folder });
      }
    }
  } else if (environment.platform === "darwin") {
    const cloud = path.join(environment.home, "Library", "CloudStorage");
    const names = await readdir(cloud).catch(() => [] as string[]);
    folders.push(...names.filter((name) => /^OneDrive/i.test(name)).map((name) => path.join(cloud, name)));
  }
  const existing: string[] = [];
  for (const folder of folders) {
    // resolve drops a separator at the end, which the environment can have.
    const normal = folder?.trim() && path.isAbsolute(folder.trim()) ? path.resolve(folder.trim()) : undefined;
    if (normal && !existing.some((item) => same(item, normal)) && (await isFolder(normal))) {
      existing.push(normal);
    }
  }
  return { folders: existing, libraries: libraries.filter(({ folder }) => existing.some((item) => same(item, path.resolve(folder)))) };
}

/** The address and decoded path that a link names, or undefined if it is not an https link. */
export function parseTeamLink(link: string): { readonly origin: string; readonly path: string } | undefined {
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.hostname === "") {
    return undefined;
  }
  // The browser shows a folder as a page of the library, with the folder in `id`.
  const id = url.searchParams.get("id");
  let address = id?.startsWith("/") ? id : decode(url.pathname);
  // Copy link for people with access: /:f:/r/sites/...
  address = address.replace(/^\/:[a-z]:\/r(?=\/)/i, "");
  if (!id?.startsWith("/")) {
    address = address.replace(/(?:\/Forms)?\/[^/]*\.aspx$/i, "");
  }
  return { origin: url.origin, path: address.replace(/\/+$/, "") };
}

/**
 * Where OneDrive keeps the folder of a link on this computer, or undefined if it is not
 * synchronized here. A sharing link such as /:f:/s/... does not name the folder, so only a
 * shortcut with the same name can match it.
 */
export async function resolveTeamLink(link: string, locations: OneDriveLocations): Promise<string | undefined> {
  const parsed = parseTeamLink(link);
  if (!parsed || /^\/:[a-z]:\//i.test(parsed.path)) {
    return undefined;
  }
  const full = `${parsed.origin}${parsed.path}`.toLowerCase();
  const segments = parsed.path.split("/").filter((item) => item !== "");
  if (segments.some((item) => item === "." || item === ".." || /[\\:]/.test(item))) {
    return undefined;
  }
  const candidates: string[] = [];
  const libraries = [...locations.libraries].sort((first, second) => second.url.length - first.url.length);
  for (const library of libraries) {
    const base = library.url.toLowerCase();
    if (full === base || full.startsWith(`${base}/`)) {
      const rest = full === base ? [] : segments.slice(segments.length - full.slice(base.length + 1).split("/").filter((item) => item !== "").length);
      candidates.push(path.join(library.folder, ...rest));
      // A library can be synchronized from one of its folders on.
      for (let index = 1; index < rest.length; index += 1) {
        if (same(path.basename(library.folder), rest[index - 1]!)) {
          candidates.push(path.join(library.folder, ...rest.slice(index)));
        }
      }
    }
  }
  // Add shortcut to My files puts the folder, under its name, into OneDrive.
  const name = segments.at(-1);
  if (name !== undefined) {
    candidates.push(...locations.folders.map((folder) => path.join(folder, name)));
  }
  for (const candidate of candidates) {
    if (await isFolder(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

async function isFolder(folder: string): Promise<boolean> {
  try {
    return (await stat(folder)).isDirectory();
  } catch {
    return false;
  }
}

function same(first: string, second: string): boolean {
  return first.toLowerCase() === second.toLowerCase();
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
