import path from "node:path";
import { dockerInstructions } from "../../configuration/docker/dockerfile";
import { ConfigParseError } from "../../configuration/parsedConfig";
import { parseManifest } from "../../configuration/runtime-config/packageJson";
import { findNodeCommands, findRuntimeFlags } from "../../configuration/runtime-config/runtimeFlags";
import { readDependencyInventory } from "../../dependency/dependencyInventory";
import type {
  DependencyInventory,
  ExportFolderMapping,
  NodeCommandUsage,
  NativeDependency,
  PackageManifestSummary,
  ProjectMetadata,
  RuntimeConfigFile,
  RuntimeFlagUsage,
  ToolUsage,
} from "../../models/projectMetadata";
import { asRecord, byText, unique } from "../../utils/guards";
import type { ProjectDiscoverer, WorkspaceFiles } from "../contracts";
import { WorkspaceAccessError } from "../workspace/WorkspaceReader";
import { TOOLS } from "./fileClassifier";
import { choosePackages, isInScope, joinPath } from "./packageOwnership";
import { DEFAULT_SCAN_LIMITS, scanWorkspace, type ScanLimits, type ScanResult } from "./workspaceScanner";

const DEPENDENCY_SECTIONS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];

/** Builds project metadata from file names and a small set of configuration files. */
export class ProjectDiscovery implements ProjectDiscoverer {
  public constructor(private readonly limits: ScanLimits = DEFAULT_SCAN_LIMITS) {}

  public async discover(files: WorkspaceFiles, signal?: AbortSignal): Promise<ProjectMetadata> {
    const scan = await scanWorkspace(files.root, this.limits, signal);
    const warnings = [...scan.warnings];
    const found = scan.packageDirectories.length > 0;
    if (!found) {
      warnings.push("No package.json was found in this workspace.");
    }
    const analyzedPackages = found ? choosePackages(scan.packageDirectories) : [""];
    const inScope = (file: string): boolean => isInScope(file, analyzedPackages, scan.packageDirectories);

    const packages: PackageInfo[] = [];
    for (const directory of analyzedPackages) {
      signal?.throwIfAborted();
      const manifestPath = joinPath(directory, "package.json");
      const manifest = found ? await readManifest(files, manifestPath, warnings) : {};
      packages.push({
        directory,
        manifestPath,
        manifest,
        declared: new Map(DEPENDENCY_SECTIONS.flatMap((section) => Object.entries(asRecord(manifest[section])))),
      });
    }
    const sourceFiles = scan.files.sourceFiles.filter(inScope);

    // A package at the root, or the only one, names the project.
    const main = packages.find((item) => item.directory === "") ?? (packages.length === 1 ? packages[0] : undefined);
    const name = main?.manifest.name;
    const packageManifest: PackageManifestSummary = {
      found,
      ...(typeof name === "string" && name !== "" ? { name } : {}),
      scripts: unique(packages.flatMap(({ manifest }) => Object.keys(asRecord(manifest.scripts)))),
      dependencyCount: new Set(packages.flatMap(({ declared }) => [...declared.keys()])).size,
    };

    const dependencies = await readDependencyInventory(
      files,
      {
        packages: packages.map(({ directory, declared }) => ({ directory, dependencies: new Set(declared.keys()) })),
        lockfiles: scan.files.lockfiles,
      },
      warnings,
      signal,
    );

    return {
      projectName: packageManifest.name ?? (path.basename(files.root) || "Workspace"),
      analyzedPackages,
      samplePackageSources: scan.files.sourceFiles.length - sourceFiles.length,
      packageDirectories: scan.packageDirectories,
      scannedFileCount: scan.scannedFileCount,
      truncated: scan.truncated,
      languages: scan.languages,
      files: { ...scan.files, sourceFiles },
      packageManifest,
      tools: findTools(packages, scan.files.configurationFiles.filter(inScope)),
      ...(await findCommands(files, packages, scan.files.runtimeConfigFiles.filter((file) => inScope(file.path)), warnings)),
      exportFolderMappings: findExportFolders(packages),
      nativeDependencies: findNativeDependencies(scan, analyzedPackages, dependencies),
      dependencies,
      warnings,
    };
  }
}

interface PackageInfo {
  readonly directory: string;
  readonly manifestPath: string;
  readonly manifest: Record<string, unknown>;
  /** Every declared dependency with its range. */
  readonly declared: ReadonlyMap<string, unknown>;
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

function findTools(packages: readonly PackageInfo[], configs: readonly string[]): ToolUsage[] {
  const tools = TOOLS.flatMap((tool): ToolUsage[] => {
    const evidence = configs.filter((file) => tool.configFile.test(path.posix.basename(file).toLowerCase()));
    for (const { manifest, manifestPath, declared } of packages) {
      if (tool.manifestKey && manifest[tool.manifestKey] !== undefined) {
        evidence.push(`${manifestPath} (${tool.manifestKey})`);
      }
      if (declared.has(tool.packageName)) {
        evidence.push(`${manifestPath} (dependency)`);
      }
    }
    const range = packages.map(({ declared }) => declared.get(tool.packageName)).find((item) => typeof item === "string");
    return evidence.length === 0
      ? []
      : [{ name: tool.name, ...(typeof range === "string" ? { declaredRange: range } : {}), evidence }];
  });

  const testRunnerScripts = packages.flatMap(({ manifest, manifestPath }) =>
    scriptEntries(manifest)
      .filter(([, command]) => /\bnode(?:\.exe)?\s(?:[^&|;]*\s)?--test(?:\s|$)/.test(command))
      .map(([name]) => `${manifestPath} (scripts.${name})`),
  );
  if (testRunnerScripts.length > 0) {
    tools.push({ name: "Node.js test runner", evidence: testRunnerScripts });
  }
  return tools;
}

/** Flags and commands of `node` in package scripts and Dockerfiles. */
async function findCommands(
  files: WorkspaceFiles,
  packages: readonly PackageInfo[],
  configs: readonly RuntimeConfigFile[],
  warnings: string[],
): Promise<{ runtimeFlags: RuntimeFlagUsage[]; nodeCommands: NodeCommandUsage[] }> {
  const usages = new Map<string, { locations: string[]; files: string[] }>();
  const nodeCommands: NodeCommandUsage[] = [];
  const record = (command: string, file: string, location: string): void => {
    for (const flag of findRuntimeFlags(command)) {
      const usage = usages.get(flag) ?? { locations: [], files: [] };
      usage.locations.push(location);
      usage.files.push(file);
      usages.set(flag, usage);
    }
    nodeCommands.push(...findNodeCommands(command).map((name) => ({ command: name, file, location })));
  };

  for (const { manifest, manifestPath } of packages) {
    for (const [name, command] of scriptEntries(manifest)) {
      record(command, manifestPath, `${manifestPath} (scripts.${name})`);
    }
  }
  for (const file of configs) {
    if (file.kind !== "dockerfile") {
      continue;
    }
    try {
      for (const { keyword, args, line } of dockerInstructions(await files.readText(file.path))) {
        if (["CMD", "ENTRYPOINT", "ENV", "RUN"].includes(keyword)) {
          record(args, file.path, `${file.path}:${line}`);
        }
      }
    } catch (error) {
      warnings.push(`Runtime flags in ${file.path} were not checked: ${explain(error)}.`);
    }
  }
  const runtimeFlags = [...usages]
    .map(([flag, usage]) => ({ flag, ...usage }))
    .sort((left, right) => byText(left.flag, right.flag));
  return { runtimeFlags, nodeCommands };
}

/**
 * Keys of "exports" and "imports" that end with "/", such as "./features/". Conditions such as
 * "import" and "require" can hold more of them, so nested objects are searched too.
 */
function findExportFolders(packages: readonly PackageInfo[]): ExportFolderMapping[] {
  const found: ExportFolderMapping[] = [];
  const visit = (value: unknown, file: string): void => {
    for (const [key, item] of Object.entries(asRecord(value))) {
      if ((key.startsWith(".") || key.startsWith("#")) && key.endsWith("/")) {
        found.push({ file, key });
      }
      visit(item, file);
    }
  };
  for (const { manifest, manifestPath } of packages) {
    visit(manifest.exports, manifestPath);
    visit(manifest.imports, manifestPath);
  }
  return found;
}

function findNativeDependencies(
  scan: ScanResult,
  analyzedPackages: readonly string[],
  dependencies: DependencyInventory,
): NativeDependency[] {
  const own = analyzedPackages
    .map((directory) => joinPath(directory, "binding.gyp"))
    .filter((file) => scan.gypFiles.includes(file))
    .map((file): NativeDependency => ({ name: "(this project)", certainty: "confirmed", evidence: `${file}: builds a native addon` }));
  const installed = new Map(
    dependencies.packages.flatMap(({ name, version, native }) =>
      native ? [[`${name}@${version}`, { name, version, ...native }] as const] : [],
    ),
  );
  return [...own, ...[...installed.values()].sort((left, right) => byText(left.name, right.name))];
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
