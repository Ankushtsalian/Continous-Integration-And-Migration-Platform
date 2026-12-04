import path from "node:path";
import { dockerInstructions } from "../../configuration/docker/dockerfile";
import { ConfigParseError } from "../../configuration/parsedConfig";
import { parseManifest } from "../../configuration/runtime-config/packageJson";
import { findRuntimeFlags } from "../../configuration/runtime-config/runtimeFlags";
import { readDependencyInventory } from "../../dependency/dependencyInventory";
import type {
  DependencyInventory,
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
import { isInScope, joinPath } from "./packageOwnership";
import { DEFAULT_SCAN_LIMITS, scanWorkspace, type ScanLimits, type ScanResult } from "./workspaceScanner";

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

    const sourceFiles = scan.files.sourceFiles.filter((file) => isInScope(file, projectRoot, scan.packageDirectories));
    const otherPackageSources = scan.files.sourceFiles.length - sourceFiles.length;
    if (otherPackageSources > 0) {
      warnings.push(
        `Only the package at the workspace root was analyzed. ${otherPackageSources} source files belong to packages in subfolders. Open the folder of a package to migrate it.`,
      );
    }

    const declared = new Map<string, unknown>(
      DEPENDENCY_SECTIONS.flatMap((section) => Object.entries(asRecord(manifest[section]))),
    );
    const packageManifest: PackageManifestSummary = {
      found,
      ...(typeof manifest.name === "string" && manifest.name !== "" ? { name: manifest.name } : {}),
      scripts: Object.keys(asRecord(manifest.scripts)),
      dependencyCount: declared.size,
    };

    const dependencies = await readDependencyInventory(
      files,
      { projectRoot, lockfiles: scan.files.lockfiles, directDependencies: new Set(declared.keys()) },
      warnings,
      signal,
    );

    return {
      projectName: packageManifest.name ?? (path.basename(files.root) || "Workspace"),
      projectRoot,
      otherPackageSources,
      packageDirectories: scan.packageDirectories,
      scannedFileCount: scan.scannedFileCount,
      truncated: scan.truncated,
      languages: scan.languages,
      files: {
        ...scan.files,
        sourceFiles,
      },
      packageManifest,
      tools: findTools(manifest, manifestPath, declared, scan, projectRoot),
      runtimeFlags: await findFlags(files, manifest, manifestPath, scan, projectRoot, warnings),
      nativeDependencies: findNativeDependencies(scan, projectRoot, dependencies),
      dependencies,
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
  const usages = new Map<string, { locations: string[]; files: string[] }>();
  const record = (command: string, file: string, location: string): void => {
    for (const flag of findRuntimeFlags(command)) {
      const usage = usages.get(flag) ?? { locations: [], files: [] };
      usage.locations.push(location);
      usage.files.push(file);
      usages.set(flag, usage);
    }
  };

  for (const [name, command] of scriptEntries(manifest)) {
    record(command, manifestPath, `${manifestPath} (scripts.${name})`);
  }
  for (const file of scan.files.runtimeConfigFiles) {
    if (file.kind !== "dockerfile" || !isInScope(file.path, projectRoot, scan.packageDirectories)) {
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
  return [...usages]
    .map(([flag, usage]) => ({ flag, ...usage }))
    .sort((left, right) => byText(left.flag, right.flag));
}

function findNativeDependencies(
  scan: ScanResult,
  projectRoot: string,
  dependencies: DependencyInventory,
): NativeDependency[] {
  const gypFile = joinPath(projectRoot, "binding.gyp");
  const own: NativeDependency[] = scan.gypFiles.includes(gypFile)
    ? [{ name: "(this project)", certainty: "confirmed", evidence: `${gypFile}: builds a native addon` }]
    : [];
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
