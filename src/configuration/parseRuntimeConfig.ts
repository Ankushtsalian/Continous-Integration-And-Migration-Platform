import type { RuntimeConfigKind } from "../models/projectMetadata";
import { parseGithubActions } from "./ci-cd/githubActions";
import {
  parseAzurePipelines,
  parseBitbucketPipelines,
  parseCircleCi,
  parseGitlabCi,
  parseTravis,
} from "./ci-cd/otherProviders";
import { parseCompose } from "./docker/compose";
import { parseDockerfile } from "./docker/dockerfile";
import type { ParsedConfig } from "./parsedConfig";
import { parseDeploymentConfig } from "./runtime-config/deployment";
import { parsePackageJson } from "./runtime-config/packageJson";
import { parseToolVersions, parseVersionFile } from "./runtime-config/versionFiles";

/** One parser per file kind. Adding a kind is a compile error until it is mapped here. */
const PARSERS: Readonly<Record<RuntimeConfigKind, (text: string) => ParsedConfig>> = {
  "package-json": parsePackageJson,
  nvmrc: (text) => parseVersionFile("nvmrc", text),
  "node-version-file": (text) => parseVersionFile("node-version-file", text),
  "tool-versions": parseToolVersions,
  dockerfile: parseDockerfile,
  "docker-compose": parseCompose,
  "github-actions": parseGithubActions,
  "gitlab-ci": parseGitlabCi,
  "azure-pipelines": parseAzurePipelines,
  circleci: parseCircleCi,
  "bitbucket-pipelines": parseBitbucketPipelines,
  travis: parseTravis,
  jenkins: () => ({
    declarations: [],
    notes: ["Jenkinsfiles are Groovy programs and are not analyzed; check their Node.js version manually"],
  }),
  deployment: parseDeploymentConfig,
};

export function parseRuntimeConfig(kind: RuntimeConfigKind, text: string): ParsedConfig {
  return PARSERS[kind](text);
}
