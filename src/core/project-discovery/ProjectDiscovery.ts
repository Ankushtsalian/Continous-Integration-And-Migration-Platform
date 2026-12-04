import path from "node:path";
import { dockerInstructions } from "../../configuration/docker/dockerfile";
import { ConfigParseError } from "../../configuration/parsedConfig";
import { parseManifest } from "../../configuration/runtime-config/packageJson";
import { findRuntimeFlags } from "../../configuration/runtime-config/runtimeFlags";
import type {
  NativeDependency,
  PackageManifestSummary,
  ProjectMetadata,
  RuntimeFlagUsage,
  ToolUsage,
} from "../../models/projectMetadata";
import { asRecord, byText } from "../../utils/guards";
import type { ProjectDiscoverer, WorkspaceFiles } from "../contracts";
import { WorkspaceAccessError } from "../workspace/WorkspaceReader";
import { TOOLS } from "./fileClassifier";
import { nativeDependenciesFromLockfile } from "./nativeDependencies";
import { isInScope, joinPath } from "./packageOwnership";
import { DEFAULT_SCAN_LIMITS, scanWorkspace, type ScanLimits, type ScanResult } from "./workspaceScanner";

const MAX_LOCKFILE_BYTES = 20_000_000;
const DEPENDENCY_SECTIONS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];

/** Builds project metadata from file names and a small set of configuration files. */
export class ProjectDiscovery implements ProjectDiscoverer {
  public constructor(private readonly limits: ScanLimits = DEFAULT_SCAN_LIMITS) {}

  public async discover(files: WorkspaceFiles, signal?: AbortSignal): Promise<ProjectMetadata> {
    const scan = await scanWorkspace(files.root, this.limits, signal);
    const warnings = [...scan.warnings];
    const projectRoot = chooseProjectRoot(scan.packageDirectories, warnings);

    const manifestPath = joinPath(projectRoot, "package.json");
    const found = scan.packageDirectories.includes(projectRoot);
    const manifest = found ? await readManifest(files, manifestPath, warnings) : {};
    signal?.throwIfAborted();

    const dependencies = new Map<string, unknown>(
      DEPENDENCY_SECTIONS.flatMap((section) => Object.entries(asRecord(manifest[section]))),
    );
    const packageManifest: PackageManifestSummary = {
      found,
      ...(typeof manifest.name === "string" && manifest.name !== "" ? { name: manifest.name } : {}),
      scripts: Object.keys(asRecord(manifest.scripts)),
      dependencyCount: dependencies.size,
    };

    return {
      projectName: packageManifest.name ?? (path.basename(files.root) || "Workspace"),
      projectRoot,
      packageDirectories: scan.packageDirectories,
      scannedFileCount: scan.scannedFileCount,
      truncated: scan.truncated,
      languages: scan.languages,
      files: scan.files,
      packageManifest,
      tools: findTools(manifest, manifestPath, dependencies, scan, projectRoot),
      runtimeFlags: await findFlags(files, manifest, manifestPath, scan, projectRoot, warnings),
      nativeDependencies: await findNativeDependencies(files, scan, projectRoot, warnings),
      warnings,
    };
  }
}

function chooseProjectRoot(packageDirectories: readonly string[], warnings: string[]): string {
  const [first] = packageDirectories;
  if (first === undefined) {
    warnings.push("No package.json was found in this workspace.");
    return "";
  }
  if (packageDirectories.includes("") || packageDirectories.length > 1) {
    if (!packageDirectories.includes("")) {
      warnings.push(
        `There is no package.json at the workspace root, but ${packageDirectories.length} were found in subfolders. Open one of those folders to analyze it on its own.`,
      );
    }
    return "";
  }
  return first;
}

async function readManifest(
  files: WorkspaceFiles,
  manifestPath: string,
  warnings: string[],
): Promise<Record<string, unknown>> {
  try {
    return parseManifest(await files.readText(manifestPath));
  } catch (error) {
    warnings.push(`${manifestPath} was skipped: ${explain(error)}.`);
    return {};
  }
}

function findTools(
  manifest: Record<string, unknown>,
  manifestPath: string,
  dependencies: ReadonlyMap<string, unknown>,
  scan: ScanResult,
  projectRoot: string,
): ToolUsage[] {
  const configs = scan.files.configurationFiles.filter((file) =>
    isInScope(file, projectRoot, scan.packageDirectories),
  );
  const tools = TOOLS.flatMap((tool): ToolUsage[] => {
    const declared = dependencies.get(tool.packageName);
    const evidence = configs.filter((file) => tool.configFile.test(path.posix.basename(file).toLowerCase()));
    if (tool.manifestKey && manifest[tool.manifestKey] !== undefined) {
      evidence.push(`${manifestPath} (${tool.manifestKey})`);
    }
    if (declared !== undefined) {
      evidence.push(`${manifestPath} (dependency)`);
    }
    return evidence.length === 0
      ? []
      : [{ name: tool.name, ...(typeof declared === "string" ? { declaredRange: declared } : {}), evidence }];
  });

  const testRunnerScripts = scriptEntries(manifest)
    .filter(([, command]) => /\bnode(?:\.exe)?\s(?:[^&|;]*\s)?--test(?:\s|$)/.test(command))
    .map(([name]) => `${manifestPath} (scripts.${name})`);
  if (testRunnerScripts.length > 0) {
    tools.push({ name: "Node.js test runner", evidence: testRunnerScripts });
  }
  return tools;
}

async function findFlags(
  files: WorkspaceFiles,
  manifest: Record<string, unknown>,
  manifestPath: string,
  scan: ScanResult,
  projectRoot: string,
  warnings: string[],
): Promise<RuntimeFlagUsage[]> {
  const locationsByFlag = new Map<string, string[]>();
  const record = (command: string, location: string): void => {
    for (const flag of findRuntimeFlags(command)) {
      locationsByFlag.set(flag, [...(locationsByFlag.get(flag) ?? []), location]);
    }
  };

  for (const [name, command] of scriptEntries(manifest)) {
    record(command, `${manifestPath} (scripts.${name})`);
  }
  for (const file of scan.files.runtimeConfigFiles) {
    if (file.kind !== "dockerfile" || !isInScope(file.path, projectRoot, scan.packageDirectories)) {
      continue;
    }
    try {
      for (const { keyword, args, line } of dockerInstructions(await files.readText(file.path))) {
        if (["CMD", "ENTRYPOINT", "ENV", "RUN"].includes(keyword)) {
          record(args, `${file.path}:${line}`);
        }
      }
    } catch (error) {
      warnings.push(`Runtime flags in ${file.path} were not checked: ${explain(error)}.`);
    }
  }
  return [...locationsByFlag]
    .map(([flag, locations]) => ({ flag, locations }))
    .sort((left, right) => byText(left.flag, right.flag));
}

async function findNativeDependencies(
  files: WorkspaceFiles,
  scan: ScanResult,
  projectRoot: string,
  warnings: string[],
): Promise<NativeDependency[]> {
  const result: NativeDependency[] = [];
  if (scan.gypFiles.includes(joinPath(projectRoot, "binding.gyp"))) {
    result.push({
      name: "(this project)",
      certainty: "confirmed",
      evidence: `${joinPath(projectRoot, "binding.gyp")}: builds a native addon`,
    });
  }

  // npm-shrinkwrap.json takes precedence over package-lock.json, as it does in npm.
  const candidates = [projectRoot, ""].flatMap((directory) => [
    joinPath(directory, "npm-shrinkwrap.json"),
    joinPath(directory, "package-lock.json"),
  ]);
  const lockfile = candidates.find((candidate) => scan.files.lockfiles.includes(candidate));
  if (lockfile === undefined) {
    if (scan.files.lockfiles.length > 0) {
      warnings.push("Native dependencies were not checked: only npm lockfiles can be read for this in Phase 1.");
    }
    return result;
  }
  try {
    const dependencies = nativeDependenciesFromLockfile(
      parseManifest(await files.readText(lockfile, MAX_LOCKFILE_BYTES)),
      lockfile,
    );
    if (dependencies) {
      result.push(...dependencies);
    } else {
      warnings.push(`Native dependencies were not checked: ${lockfile} uses the older version 1 format.`);
    }
  } catch (error) {
    warnings.push(`Native dependencies were not checked: ${lockfile} was skipped (${explain(error)}).`);
  }
  return result;
}

function scriptEntries(manifest: Record<string, unknown>): [string, string][] {
  return Object.entries(asRecord(manifest.scripts)).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string",
  );
}

/** Only known error types carry content-free messages; anything else is a defect. */
function explain(error: unknown): string {
  if (error instanceof ConfigParseError || error instanceof WorkspaceAccessError) {
    return error.message.replace(/\.$/, "");
  }
  throw error;
}
