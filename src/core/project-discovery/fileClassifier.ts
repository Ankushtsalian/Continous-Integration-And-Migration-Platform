import type { RuntimeConfigKind } from "../../models/projectMetadata";

export const LOCKFILES: ReadonlySet<string> = new Set([
  "npm-shrinkwrap.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
]);

const LANGUAGES: Readonly<Record<string, string>> = {
  cjs: "JavaScript",
  js: "JavaScript",
  jsx: "JavaScript",
  mjs: "JavaScript",
  cts: "TypeScript",
  mts: "TypeScript",
  ts: "TypeScript",
  tsx: "TypeScript",
};

/** Dependencies and generated output: recorded or skipped, never descended into. */
const DEPENDENCY_DIRECTORIES = new Set([
  ".cimp",
  ".git",
  ".hg",
  ".svn",
  ".cache",
  ".next",
  ".nuxt",
  ".turbo",
  ".yarn",
  ".pnpm-store",
  ".vscode-test",
  "bower_components",
  "coverage",
  "node_modules",
  "vendor",
]);
const BUILD_DIRECTORIES = new Set(["build", "dist", "out"]);
const SOURCE_DIRECTORIES = new Set(["src", "source", "app", "lib", "server"]);
const TEST_DIRECTORIES = new Set(["test", "tests", "__tests__", "spec", "e2e"]);

export type DirectoryRole = "skip" | "build" | "source" | "test" | "other";

export function classifyDirectory(name: string): DirectoryRole {
  const key = name.toLowerCase();
  if (DEPENDENCY_DIRECTORIES.has(key)) {
    return "skip";
  }
  if (BUILD_DIRECTORIES.has(key)) {
    return "build";
  }
  if (SOURCE_DIRECTORIES.has(key)) {
    return "source";
  }
  return TEST_DIRECTORIES.has(key) ? "test" : "other";
}

export function languageOf(fileName: string): string | undefined {
  const extension = fileName.slice(fileName.lastIndexOf(".") + 1).toLowerCase();
  return Object.hasOwn(LANGUAGES, extension) ? LANGUAGES[extension] : undefined;
}

/** Source that people edit: no type declarations and no minified files. */
export function isEditableSource(fileName: string): boolean {
  return languageOf(fileName) !== undefined && !/\.(?:d\.[cm]?ts|min\.[cm]?js)$/i.test(fileName);
}

export interface ToolDefinition {
  readonly name: string;
  readonly packageName: string;
  readonly configFile: RegExp;
  /** Key that configures the tool inside package.json. */
  readonly manifestKey?: string;
}

export const TOOLS: readonly ToolDefinition[] = [
  { name: "TypeScript", packageName: "typescript", configFile: /^tsconfig(?:\..+)?\.json$/ },
  {
    name: "Babel",
    packageName: "@babel/core",
    configFile: /^(?:babel\.config\.(?:js|cjs|mjs|json|cts)|\.babelrc(?:\..+)?)$/,
    manifestKey: "babel",
  },
  { name: "Webpack", packageName: "webpack", configFile: /^webpack(?:\..+)?\.(?:js|cjs|mjs|ts)$/ },
  {
    name: "ESLint",
    packageName: "eslint",
    configFile: /^(?:eslint\.config\.(?:js|cjs|mjs|ts|mts|cts)|\.eslintrc(?:\..+)?)$/,
    manifestKey: "eslintConfig",
  },
  {
    name: "Jest",
    packageName: "jest",
    configFile: /^jest\.config\.(?:js|cjs|mjs|ts|json)$/,
    manifestKey: "jest",
  },
  { name: "Mocha", packageName: "mocha", configFile: /^\.mocharc\.(?:js|cjs|json|jsonc|ya?ml)$/, manifestKey: "mocha" },
];

export function isToolConfiguration(fileName: string): boolean {
  const key = fileName.toLowerCase();
  return TOOLS.some((tool) => tool.configFile.test(key));
}

/** Identifies files that can state a Node.js version. Paths use forward slashes. */
export function classifyRuntimeConfig(relativePath: string): RuntimeConfigKind | undefined {
  const filePath = relativePath.toLowerCase();
  const name = filePath.slice(filePath.lastIndexOf("/") + 1);

  switch (name) {
    case "package.json":
      return "package-json";
    case ".nvmrc":
      return "nvmrc";
    case ".node-version":
      return "node-version-file";
    case ".tool-versions":
      return "tool-versions";
    case "jenkinsfile":
      return "jenkins";
  }
  if (/^(?:dockerfile|containerfile)(?:\..+)?$/.test(name) || name.endsWith(".dockerfile")) {
    return name.endsWith(".dockerignore") ? undefined : "dockerfile";
  }
  if (/^(?:docker-)?compose(?:[.-].+)?\.ya?ml$/.test(name)) {
    return "docker-compose";
  }
  // CI services only read these files from fixed locations at the repository root.
  if (/^\.github\/(?:workflows\/[^/]+\.ya?ml|actions\/(?:.+\/)?action\.ya?ml)$/.test(filePath)) {
    return "github-actions";
  }
  if (/^\.gitlab-ci\.ya?ml$/.test(filePath)) {
    return "gitlab-ci";
  }
  if (/^(?:\.?azure-pipelines(?:[.-][^/]+)?\.ya?ml|\.?azure-pipelines\/.+\.ya?ml)$/.test(filePath)) {
    return "azure-pipelines";
  }
  if (/^\.circleci\/config\.ya?ml$/.test(filePath)) {
    return "circleci";
  }
  if (filePath === "bitbucket-pipelines.yml") {
    return "bitbucket-pipelines";
  }
  if (filePath === ".travis.yml") {
    return "travis";
  }
  return /^(?:serverless|template|app)\.ya?ml$/.test(name) ? "deployment" : undefined;
}
