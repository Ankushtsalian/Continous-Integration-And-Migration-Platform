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
}

export interface NativeDependency {
  readonly name: string;
  readonly version?: string;
  /** `likely`: uses a native build helper. `possible`: only has an install script. */
  readonly certainty: "confirmed" | "likely" | "possible";
  readonly evidence: string;
}

export interface ProjectMetadata {
  readonly projectName: string;
  /** Workspace-relative directory of the analyzed package; "" is the root. */
  readonly projectRoot: string;
  /** Every directory that contains a package.json. */
  readonly packageDirectories: readonly string[];
  readonly scannedFileCount: number;
  readonly truncated: boolean;
  readonly languages: Readonly<Record<string, number>>;
  readonly files: ProjectFileInventory;
  readonly packageManifest: PackageManifestSummary;
  readonly tools: readonly ToolUsage[];
  readonly runtimeFlags: readonly RuntimeFlagUsage[];
  readonly nativeDependencies: readonly NativeDependency[];
  readonly warnings: readonly string[];
}
