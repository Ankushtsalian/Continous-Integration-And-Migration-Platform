import type { VersionDeclaration } from "../../models/versionEvidence";
import { asRecord, isRecord, unique } from "../../utils/guards";
import { expandVariables, imageDeclaration } from "../docker/nodeImage";
import type { ParsedConfig } from "../parsedConfig";
import { childPath, parseYaml, scalar, scalars, visitRecords } from "../yaml";

function ciDeclaration(location: string, values: readonly string[], unresolvedReason?: string): VersionDeclaration {
  return {
    source: "ci",
    role: "declaration",
    location,
    values,
    ...(unresolvedReason === undefined ? {} : { unresolvedReason }),
  };
}

/** `image: node:20` or `image: { name: node:20 }`. */
function imageName(value: unknown): string | undefined {
  return scalar(value) ?? scalar(asRecord(value).name);
}

export function parseGitlabCi(text: string): ParsedConfig {
  const declarations: VersionDeclaration[] = [];
  for (const document of parseYaml(text).map(asRecord)) {
    const globals = asRecord(document.variables);
    const read = (image: unknown, location: string, locals: Record<string, unknown>): void => {
      const name = imageName(image);
      if (name === undefined) {
        return;
      }
      const lookup = (key: string): string | undefined => {
        const value = locals[key] ?? globals[key];
        return scalar(value) ?? scalar(asRecord(value).value);
      };
      const declaration = imageDeclaration("ci", location, [expandVariables(name, lookup)]);
      if (declaration) {
        declarations.push(declaration);
      }
    };
    read(document.image, "image", {});
    for (const [name, job] of Object.entries(document)) {
      if (isRecord(job) && name !== "image" && name !== "variables") {
        read(job.image, `${name}.image`, asRecord(job.variables));
      }
    }
  }
  return { declarations, notes: [] };
}

export function parseAzurePipelines(text: string): ParsedConfig {
  const declarations: VersionDeclaration[] = [];

  const visit = (value: unknown, location: string, inherited: ReadonlyMap<string, readonly string[]>): void => {
    if (Array.isArray(value)) {
      value.forEach((item, index) => visit(item, childPath(location, index), inherited));
      return;
    }
    if (!isRecord(value)) {
      return;
    }
    const variables = new Map([...inherited, ...azureVariables(value)]);
    const task = scalar(value.task) ?? "";
    const inputs = asRecord(value.inputs);
    const key = /^NodeTool@/i.test(task) ? "versionSpec" : /^UseNode@/i.test(task) ? "version" : undefined;
    const input = key && scalar(inputs[key]);
    if (key && input) {
      declarations.push(resolveAzure(input, `${location}.inputs.${key}`, variables));
    }
    for (const [name, child] of Object.entries(value)) {
      visit(child, childPath(location, name), variables);
    }
  };
  parseYaml(text).forEach((document) => visit(document, "", new Map()));
  return { declarations, notes: [] };
}

function azureVariables(scope: Record<string, unknown>): Map<string, readonly string[]> {
  const result = new Map<string, readonly string[]>();
  const { variables } = scope;
  const entries: [unknown, unknown][] = Array.isArray(variables)
    ? variables.map(asRecord).map((entry) => [entry.name, entry.value])
    : Object.entries(asRecord(variables));
  for (const [name, value] of entries) {
    if (typeof name === "string" && scalar(value) !== undefined) {
      result.set(name, scalars(value));
    }
  }
  // Each matrix leg assigns its own value, so the variable has several alternatives.
  for (const leg of Object.values(asRecord(asRecord(scope.strategy).matrix))) {
    for (const name of Object.keys(asRecord(leg))) {
      const values = Object.values(asRecord(asRecord(scope.strategy).matrix)).flatMap((other) =>
        scalars(asRecord(other)[name]),
      );
      result.set(name, unique(values));
    }
  }
  return result;
}

function resolveAzure(
  input: string,
  location: string,
  variables: ReadonlyMap<string, readonly string[]>,
): VersionDeclaration {
  const reference = /\$\(([^)]+)\)/.exec(input);
  const values = reference ? variables.get(reference[1] ?? "") : [input];
  const resolved = (values ?? []).map((value) => (reference ? input.replace(reference[0], () => value) : value));
  return resolved.length === 0 || resolved.some((value) => /\$\(|\$\{\{|\$\[/.test(value))
    ? ciDeclaration(location, [], "The value uses a pipeline variable or parameter that is not set in this file.")
    : ciDeclaration(location, resolved);
}

export function parseCircleCi(text: string): ParsedConfig {
  const declarations: VersionDeclaration[] = [];
  const unresolvedReason = "The value uses a pipeline parameter that CIMP does not evaluate.";
  for (const document of parseYaml(text)) {
    visitRecords(document, (record, location) => {
      if (Array.isArray(record.docker)) {
        record.docker.forEach((entry, index) => {
          const image = scalar(asRecord(entry).image);
          const imageLocation = `${childPath(location, "docker")}[${index}].image`;
          if (image?.includes("<<")) {
            if (/(?:^|\/)node:/.test(image)) {
              declarations.push(ciDeclaration(imageLocation, [], unresolvedReason));
            }
            return;
          }
          const declaration = image && imageDeclaration("ci", imageLocation, [image]);
          if (declaration) {
            declarations.push(declaration);
          }
        });
      }
      const orbVersion = scalar(record["node-version"]);
      if (orbVersion !== undefined) {
        const orbLocation = childPath(location, "node-version");
        declarations.push(
          orbVersion.includes("<<")
            ? ciDeclaration(orbLocation, [], unresolvedReason)
            : ciDeclaration(orbLocation, [orbVersion]),
        );
      }
    });
  }
  return { declarations, notes: [] };
}

export function parseBitbucketPipelines(text: string): ParsedConfig {
  const declarations: VersionDeclaration[] = [];
  for (const document of parseYaml(text)) {
    visitRecords(document, (record, location) => {
      const image = imageName(record.image);
      const declaration =
        image && imageDeclaration("ci", childPath(location, "image"), [expandVariables(image, () => undefined)]);
      if (declaration) {
        declarations.push(declaration);
      }
    });
  }
  return { declarations, notes: [] };
}

export function parseTravis(text: string): ParsedConfig {
  const declarations: VersionDeclaration[] = [];
  for (const document of parseYaml(text)) {
    visitRecords(document, (record, location) => {
      const versions = scalars(record.node_js);
      if (versions.length > 0) {
        declarations.push(ciDeclaration(childPath(location, "node_js"), versions));
      }
    });
  }
  return { declarations, notes: [] };
}
