import type { VersionDeclaration } from "../../models/versionEvidence";
import { asRecord, isRecord, unique } from "../../utils/guards";
import { imageDeclaration } from "../docker/nodeImage";
import type { ParsedConfig } from "../parsedConfig";
import { parseYaml, scalar } from "../yaml";

interface ExpressionScope {
  readonly matrix: unknown;
  /** Innermost first. */
  readonly env: readonly Record<string, unknown>[];
}

interface Resolution {
  readonly values: readonly string[];
  readonly unresolvedReason?: string;
}

/** Workflows and composite actions: setup-node inputs and job container images. */
export function parseGithubActions(text: string): ParsedConfig {
  const declarations: VersionDeclaration[] = [];
  const notes: string[] = [];

  for (const document of parseYaml(text).map(asRecord)) {
    for (const [jobId, jobValue] of Object.entries(asRecord(document.jobs))) {
      const job = asRecord(jobValue);
      const scope: ExpressionScope = {
        matrix: asRecord(job.strategy).matrix,
        env: [asRecord(job.env), asRecord(document.env)],
      };
      const image = scalar(job.container) ?? scalar(asRecord(job.container).image);
      if (image !== undefined) {
        const { values, unresolvedReason } = resolve(image, scope);
        const declaration = imageDeclaration("ci", `jobs.${jobId}.container`, values);
        if (declaration) {
          declarations.push(declaration);
        } else if (unresolvedReason !== undefined && /(?:^|\/)node:/.test(image)) {
          declarations.push({
            source: "ci",
            role: "declaration",
            location: `jobs.${jobId}.container`,
            values: [],
            unresolvedReason,
          });
        }
      }
      readSteps(job.steps, `jobs.${jobId}.steps`, scope, declarations);
    }
    readSteps(asRecord(document.runs).steps, "runs.steps", { matrix: undefined, env: [] }, declarations);
  }
  return { declarations, notes };
}

function readSteps(
  steps: unknown,
  location: string,
  scope: ExpressionScope,
  declarations: VersionDeclaration[],
): void {
  if (!Array.isArray(steps)) {
    return;
  }
  steps.map(asRecord).forEach((step, index) => {
    if (!/(?:^|\/)setup-node(?:@|$)/.test(scalar(step.uses) ?? "")) {
      return;
    }
    // `node-version-file` needs no handling: the file it names is evidence itself.
    const input = scalar(asRecord(step.with)["node-version"]);
    if (input !== undefined) {
      declarations.push({
        source: "ci",
        role: "declaration",
        location: `${location}[${index}].with.node-version`,
        ...resolve(input, { ...scope, env: [asRecord(step.env), ...scope.env] }),
      });
    }
  });
}

/** Evaluates `matrix.*` and `env.*` references that are defined in the same file. */
function resolve(text: string, scope: ExpressionScope): Resolution {
  const expressions = [...text.matchAll(/\$\{\{\s*(.*?)\s*\}\}/g)];
  const [expression] = expressions;
  if (!expression) {
    return { values: [text] };
  }
  const body = expression[1] ?? "";
  const unresolved: Resolution = {
    values: [],
    unresolvedReason: `The value comes from a workflow expression (${referenceName(body)}) that CIMP cannot evaluate.`,
  };
  if (expressions.length > 1) {
    return unresolved;
  }

  const [context, ...keys] = body.split(".");
  let values: string[] = [];
  if (context === "matrix" && keys.length > 0) {
    values = matrixValues(scope.matrix, keys);
  } else if (context === "env" && keys.length === 1) {
    values = scope.env.flatMap((env) => scalar(env[keys[0] ?? ""]) ?? []).slice(0, 1);
  }
  if (values.length === 0 || values.some((value) => value.includes("${{"))) {
    return unresolved;
  }
  return { values: values.map((value) => text.replace(expression[0], () => value)) };
}

/** Names the reference without echoing arbitrary expression text. */
function referenceName(expression: string): string {
  return /^[\w-]+(?:\.[\w-]+)*$/.test(expression) ? expression : "a computed value";
}

function matrixValues(matrix: unknown, keys: readonly string[]): string[] {
  if (!isRecord(matrix)) {
    return [];
  }
  const [axis = "", ...rest] = keys;
  const axisValues = matrix[axis];
  if (axisValues !== undefined && !Array.isArray(axisValues)) {
    return []; // Usually `fromJSON(...)`, so the complete set is unknown.
  }
  const included = Array.isArray(matrix.include) ? matrix.include.map((entry) => asRecord(entry)[axis]) : [];
  return unique(
    [...(axisValues ?? []), ...included].flatMap(
      (value: unknown) => scalar(rest.reduce((current, key) => asRecord(current)[key], value)) ?? [],
    ),
  );
}
