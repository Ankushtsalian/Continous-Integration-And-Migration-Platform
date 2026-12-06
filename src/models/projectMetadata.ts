export type RuntimeConfigKind =
  | "package-json"
  | "nvmrc"
  | "node-version-file"
  | "tool-versions"
  | "dockerfile"
  | "docker-compose"
  | "github-actions"
  | "gitlab-ci"
  | "azure-pipelines"
  | "circleci"
  | "bitbucket-pipelines"
  | "travis"
  | "jenkins"
  | "deployment";

export interface RuntimeConfigFile {
  readonly path: string;
  readonly kind: RuntimeConfigKind;
}

export interface ProjectFileInventory {
  readonly lockfiles: readonly string[];
  readonly configurationFiles: readonly string[];
  readonly runtimeConfigFiles: readonly RuntimeConfigFile[];
  /** JavaScript and TypeScript files of the analyzed packages, without type declarations and minified files. */
  readonly sourceFiles: readonly string[];
  readonly sourceDirectories: readonly string[];
  readonly testDirectories: readonly string[];
  readonly buildDirectories: readonly string[];
  /** Listed by name only. CIMP never opens these files. */
  readonly excludedSecretFiles: readonly string[];
}

export interface PackageManifestSummary {
  readonly found: boolean;
  readonly name?: string;
  readonly scripts: readonly string[];
  readonly dependencyCount: number;
}

export interface ToolUsage {
  readonly name: string;
  /** Version range from package.json; not necessarily what is installed. */
  readonly declaredRange?: string;
  readonly evidence: readonly string[];
}

export interface RuntimeFlagUsage {
  /** Flag name only. Values are dropped because they can hold secrets. */
  readonly flag: string;
  readonly locations: readonly string[];
  /** The file of each location, in the same order. */
  readonly files: readonly string[];
}

/** A command of `node` itself, such as `debug`. */
export interface NodeCommandUsage {
  readonly command: string;
  readonly file: string;
  readonly location: string;
}

/** A key in "exports" or "imports" of a package.json that maps a whole folder: it ends with "/". */
export interface ExportFolderMapping {
  readonly file: string;
  readonly key: string;
}

export interface NativeDependency {
  readonly name: string;
  readonly version?: string;
  /** `likely`: uses a native build helper. `possible`: only has an install script. */
  readonly certainty: "confirmed" | "likely" | "possible";
  readonly evidence: string;
}

export interface ResolvedPackage {
  readonly name: string;
  readonly version: string;
  /** Declared in the analyzed package.json. */
  readonly direct: boolean;
  /** The package's own `engines.node` range. */
  readonly engines?: string;
  readonly native?: Pick<NativeDependency, "evidence"> & { readonly certainty: "likely" | "possible" };
}

export interface DependencyInventory {
  readonly source: "lockfile" | "installed-packages" | "none";
  /** The lockfiles that were read. */
  readonly files: readonly string[];
  /** False when something is unknown about some installed packages. */
  readonly complete: boolean;
  /** True when every package is listed with its version, even if nothing else is known about it. */
  readonly versionsComplete: boolean;
  readonly packages: readonly ResolvedPackage[];
  /** Lockfiles that npm 5 or 6 wrote. */
  readonly oldNpmLockfiles: readonly string[];
}

export interface ProjectMetadata {
  readonly projectName: string;
  /** Workspace-relative folders of the analyzed packages; "" is the root. Never empty. */
  readonly analyzedPackages: readonly string[];
  /** Source files of packages that are samples or test data, and are therefore not analyzed. */
  readonly samplePackageSources: number;
  /** Every directory that contains a package.json. */
  readonly packageDirectories: readonly string[];
  readonly scannedFileCount: number;
  readonly truncated: boolean;
  readonly languages: Readonly<Record<string, number>>;
  readonly files: ProjectFileInventory;
  readonly packageManifest: PackageManifestSummary;
  readonly tools: readonly ToolUsage[];
  readonly runtimeFlags: readonly RuntimeFlagUsage[];
  /** Absent in metadata that an older CIMP saved: then the rules that need it are not checked. */
  readonly nodeCommands?: readonly NodeCommandUsage[];
  readonly exportFolderMappings?: readonly ExportFolderMapping[];
  readonly nativeDependencies: readonly NativeDependency[];
  readonly dependencies: DependencyInventory;
  readonly warnings: readonly string[];
}
