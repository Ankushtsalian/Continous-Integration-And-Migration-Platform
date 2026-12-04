import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import type { ProjectFileInventory, RuntimeConfigFile } from "../../models/projectMetadata";
import { byText, errorCode } from "../../utils/guards";
import { isSecretDirectory, isSecretPath } from "../workspace/secretFiles";
import {
  classifyDirectory,
  classifyRuntimeConfig,
  isEditableSource,
  isToolConfiguration,
  languageOf,
  LOCKFILES,
} from "./fileClassifier";
import { joinPath } from "./packageOwnership";

export interface ScanLimits {
  readonly maxFiles: number;
  readonly maxDepth: number;
}

export const DEFAULT_SCAN_LIMITS: ScanLimits = { maxFiles: 20_000, maxDepth: 30 };
const CONCURRENT_DIRECTORIES = 16;

export interface ScanResult {
  readonly files: ProjectFileInventory;
  readonly packageDirectories: readonly string[];
  /** Build files of native addons in this workspace. */
  readonly gypFiles: readonly string[];
  readonly languages: Readonly<Record<string, number>>;
  readonly scannedFileCount: number;
  readonly truncated: boolean;
  readonly warnings: readonly string[];
}

/**
 * Lists workspace entries by name without opening files or following links.
 * Breadth-first, so root-level configuration is seen before any limit applies.
 */
export async function scanWorkspace(root: string, limits: ScanLimits, signal?: AbortSignal): Promise<ScanResult> {
  const lockfiles: string[] = [];
  const configurationFiles: string[] = [];
  const runtimeConfigFiles: RuntimeConfigFile[] = [];
  const sourceFiles: string[] = [];
  const sourceDirectories: string[] = [];
  const testDirectories: string[] = [];
  const buildDirectories: string[] = [];
  const excludedSecretFiles: string[] = [];
  const packageDirectories: string[] = [];
  const gypFiles: string[] = [];
  const languages = new Map<string, number>();
  const warnings: string[] = [];
  let scannedFileCount = 0;
  let fileLimitReached = false;
  let depthLimitReached = false;
  let folderUnreadable = false;

  const recordFile = (directory: string, name: string): void => {
    const filePath = joinPath(directory, name);
    scannedFileCount += 1;
    if (isEditableSource(name)) {
      // Includes secret files. The reader refuses them, and the analysis then reports them as skipped.
      sourceFiles.push(filePath);
    }
    if (isSecretPath(filePath)) {
      excludedSecretFiles.push(filePath);
      return;
    }
    const kind = classifyRuntimeConfig(filePath);
    if (kind) {
      runtimeConfigFiles.push({ path: filePath, kind });
    }
    if (kind === "package-json") {
      packageDirectories.push(directory);
    }
    if (name === "binding.gyp") {
      gypFiles.push(filePath);
    }
    if (LOCKFILES.has(name.toLowerCase())) {
      lockfiles.push(filePath);
    }
    if (isToolConfiguration(name)) {
      configurationFiles.push(filePath);
    }
    const language = languageOf(name);
    if (language) {
      languages.set(language, (languages.get(language) ?? 0) + 1);
    }
  };

  /** Returns whether the directory should be scanned. */
  const recordDirectory = (directoryPath: string, name: string): boolean => {
    if (isSecretDirectory(name)) {
      return false;
    }
    switch (classifyDirectory(name)) {
      case "skip":
        return false;
      case "build":
        buildDirectories.push(directoryPath);
        return false;
      case "source":
        sourceDirectories.push(directoryPath);
        return true;
      case "test":
        testDirectories.push(directoryPath);
        return true;
      case "other":
        return true;
    }
  };

  let level = [""];
  for (let depth = 0; level.length > 0 && !fileLimitReached; depth += 1) {
    const next: string[] = [];
    for (let index = 0; index < level.length && !fileLimitReached; index += CONCURRENT_DIRECTORIES) {
      signal?.throwIfAborted();
      const batch = level.slice(index, index + CONCURRENT_DIRECTORIES);
      const warningCount = warnings.length;
      const listings = await Promise.all(batch.map((directory) => list(root, directory, warnings)));
      folderUnreadable ||= warnings.length > warningCount;
      for (const [position, entries] of listings.entries()) {
        const directory = batch[position] ?? "";
        for (const entry of entries) {
          if (entry.isDirectory()) {
            const child = joinPath(directory, entry.name);
            if (recordDirectory(child, entry.name)) {
              next.push(child);
            }
          } else if (entry.isFile()) {
            if (scannedFileCount >= limits.maxFiles) {
              fileLimitReached = true;
              break;
            }
            recordFile(directory, entry.name);
          }
        }
      }
    }
    if (depth >= limits.maxDepth && next.length > 0) {
      depthLimitReached = true;
      break;
    }
    level = next;
  }

  if (fileLimitReached) {
    warnings.push(`The scan stopped at its limit of ${limits.maxFiles} files, so results are incomplete.`);
  }
  if (depthLimitReached) {
    warnings.push(`Folders nested more than ${limits.maxDepth} levels deep were not scanned.`);
  }
  return {
    files: {
      lockfiles: lockfiles.sort(byText),
      configurationFiles: configurationFiles.sort(byText),
      runtimeConfigFiles: runtimeConfigFiles.sort((left, right) => byText(left.path, right.path)),
      sourceFiles: sourceFiles.sort(byText),
      sourceDirectories: sourceDirectories.sort(byText),
      testDirectories: testDirectories.sort(byText),
      buildDirectories: buildDirectories.sort(byText),
      excludedSecretFiles: excludedSecretFiles.sort(byText),
    },
    packageDirectories: packageDirectories.sort(byText),
    gypFiles,
    languages: Object.fromEntries([...languages].sort(([left], [right]) => byText(left, right))),
    scannedFileCount,
    truncated: fileLimitReached || depthLimitReached || folderUnreadable,
    warnings,
  };
}

async function list(root: string, directory: string, warnings: string[]): Promise<Dirent[]> {
  try {
    const entries = await readdir(path.join(root, directory), { withFileTypes: true });
    return entries.sort((left, right) => byText(left.name, right.name));
  } catch (error) {
    if (directory === "") {
      throw new Error(`The workspace folder cannot be listed (${errorCode(error)}).`, { cause: error });
    }
    warnings.push(`${directory} could not be listed (${errorCode(error)}) and was skipped.`);
    return [];
  }
}
