import semver from "semver";
import type { FindingEvidence, FindingStatus } from "../../models/migrationPlan";
import type { RuleDetection } from "../../models/migrationRule";
import type { ProjectMetadata } from "../../models/projectMetadata";

export interface DetectionResult {
  readonly status: FindingStatus;
  readonly evidence: readonly FindingEvidence[];
  readonly explanation: string;
}

type DetectorTable = {
  readonly [K in RuleDetection["kind"]]: (
    detection: Extract<RuleDetection, { kind: K }>,
    project: ProjectMetadata,
  ) => DetectionResult;
};

/** One detector per kind. Rules choose a kind, so new rules need no new code. */
const DETECTORS: DetectorTable = {
  "runtime-flag": ({ flags }, project) => {
    // Node.js treats underscores and dashes in option names as equal.
    const wanted = new Set(flags.map(normalizeFlag));
    const evidence = project.runtimeFlags
      .filter((usage) => wanted.has(normalizeFlag(usage.flag)))
      .flatMap((usage) =>
        usage.locations.map((location) => ({
          detail: `${usage.flag} in ${location}`,
          file: usage.files[usage.locations.indexOf(location)] ?? location,
        })),
      );
    return found(evidence, "package scripts and Dockerfiles were searched for this flag");
  },

  dependency: (detection, { dependencies }) => {
    const installed = dependencies.packages.filter((item) => item.name === detection.package);
    const evidence = installed
      .filter((item) => semver.satisfies(item.version, detection.versions))
      .map((item) => ({
        detail: `${item.name} ${item.version}`,
        ...(dependencies.file === undefined ? {} : { file: dependencies.file }),
      }));
    if (evidence.length === 0 && !dependencies.complete) {
      return { status: "review", evidence, explanation: `Check the installed version of ${detection.package}` };
    }
    return found(evidence, `installed versions of ${detection.package} were checked`);
  },

  "native-addon": (_detection, { nativeDependencies, dependencies }) => {
    const evidence = nativeDependencies.map((item) => ({
      detail: `${item.name}${item.version === undefined ? "" : ` ${item.version}`} (${item.certainty})`,
      ...(dependencies.file === undefined ? {} : { file: dependencies.file }),
    }));
    if (nativeDependencies.some((item) => item.certainty !== "possible")) {
      return { status: "affected", evidence, explanation: "Native addons were found" };
    }
    return evidence.length > 0 || !dependencies.complete
      ? { status: "review", evidence, explanation: "Check whether any dependency contains a native addon" }
      : found([], "the lockfile was checked for native addons");
  },

  tool: ({ name }, project) => {
    const evidence = (project.tools.find((tool) => tool.name === name)?.evidence ?? []).map((detail) => ({ detail }));
    return found(evidence, `package scripts were checked for the ${name}`);
  },

  "project-file": ({ names }, project) => {
    const evidence = [...project.files.lockfiles, ...project.files.configurationFiles]
      .filter((file) => names.includes(file.slice(file.lastIndexOf("/") + 1)))
      .map((file) => ({ detail: file, file }));
    return found(evidence, `the project was checked for ${names.join(" and ")}`);
  },

  "source-code": ({ target }) => ({
    status: "not-checked",
    evidence: [],
    explanation: `Search the source code for: ${target}`,
  }),

  manual: ({ target }) => ({ status: "review", evidence: [], explanation: `Check: ${target}` }),
};

export function detectInProject(detection: RuleDetection, project: ProjectMetadata): DetectionResult {
  const detector = DETECTORS[detection.kind] as (
    detection: RuleDetection,
    project: ProjectMetadata,
  ) => DetectionResult;
  return detector(detection, project);
}

function found(evidence: readonly FindingEvidence[], checked: string): DetectionResult {
  return evidence.length > 0
    ? { status: "affected", evidence, explanation: "Found in this project" }
    : { status: "not-found", evidence, explanation: `No use found: ${checked}` };
}

function normalizeFlag(flag: string): string {
  return flag.replaceAll("_", "-");
}
