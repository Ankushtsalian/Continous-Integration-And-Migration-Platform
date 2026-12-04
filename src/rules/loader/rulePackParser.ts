import semver from "semver";
import type {
  KnowledgeCoverage,
  MigrationRule,
  RuleCategory,
  RuleDetection,
  RuleLevel,
  RulePack,
  RuleSeverity,
} from "../../models/migrationRule";
import { asRecord, isRecord } from "../../utils/guards";

const CATEGORIES: readonly RuleCategory[] = [
  "removed-api",
  "deprecated-api",
  "behavior",
  "default",
  "cli-flag",
  "module-system",
  "crypto",
  "native",
  "platform",
  "toolchain",
];
const SEVERITIES: readonly RuleSeverity[] = ["breaking", "warning", "info"];
const LEVELS: readonly RuleLevel[] = ["high", "medium", "low"];
const LINE_ID = /^(?:0\.\d+|[1-9]\d*)$/;

export class RulePackError extends Error {
  public constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "RulePackError";
  }
}

/** Validates an untrusted JSON document. A pack is accepted completely or not at all. */
export function parseRulePack(document: unknown): RulePack {
  const pack = asRecord(document);
  if (pack.kind !== "rule-pack" || pack.schemaVersion !== 1) {
    throw new RulePackError("The file is not a version 1 rule pack.");
  }
  const id = text(pack, "id", "The rule pack");
  const owner = `Rule pack ${id}`;
  if (pack.technology !== "nodejs") {
    throw new RulePackError(`${owner} is not for Node.js.`);
  }
  if (!Array.isArray(pack.rules)) {
    throw new RulePackError(`${owner} has no rules.`);
  }
  const defaults = asRecord(pack.defaults);
  return {
    id,
    title: text(pack, "title", owner),
    retrievedOn: text(pack, "retrievedOn", owner),
    sources: texts(pack, "sources", owner, 1),
    coverage: parseCoverage(pack.coverage, owner),
    rules: pack.rules.map((rule) => parseRule(rule, defaults, id)),
  };
}

function parseCoverage(value: unknown, owner: string): KnowledgeCoverage {
  const coverage = asRecord(value);
  const fromLine = text(coverage, "fromLine", `${owner} coverage`);
  const toLine = text(coverage, "toLine", `${owner} coverage`);
  if (!LINE_ID.test(fromLine) || !LINE_ID.test(toLine)) {
    throw new RulePackError(`${owner} coverage has an invalid release line.`);
  }
  return {
    area: text(coverage, "area", `${owner} coverage`),
    fromLine,
    toLine,
    completeness: choice(coverage, "completeness", ["complete", "curated"] as const, `${owner} coverage`),
    note: text(coverage, "note", `${owner} coverage`),
  };
}

function parseRule(value: unknown, defaults: Record<string, unknown>, packId: string): MigrationRule {
  if (!isRecord(value)) {
    throw new RulePackError(`Rule pack ${packId} contains an entry that is not a rule.`);
  }
  const rule = { ...defaults, ...value };
  const id = text(rule, "id", `A rule in ${packId}`);
  const owner = `Rule ${id}`;
  const transformation = asRecord(rule.transformation);
  if (transformation.kind !== "manual") {
    throw new RulePackError(`${owner} has an unsupported transformation kind.`);
  }
  return {
    id,
    packId,
    title: text(rule, "title", owner),
    description: text(rule, "description", owner),
    category: choice(rule, "category", CATEGORIES, owner),
    effectiveIn: releases(rule, "effectiveIn", owner),
    ...(rule.until === undefined ? {} : { until: releases(rule, "until", owner) }),
    severity: choice(rule, "severity", SEVERITIES, owner),
    confidence: choice(rule, "confidence", LEVELS, owner),
    risk: choice(rule, "risk", LEVELS, owner),
    detection: parseDetection(rule.detection, owner),
    transformation: { kind: "manual", guidance: text(transformation, "guidance", owner) },
    validation: texts(rule, "validation", owner, 1),
    rollback: text(rule, "rollback", owner),
    references: texts(rule, "references", owner, 1),
    supersedes: texts(rule, "supersedes", owner),
    requires: texts(rule, "requires", owner),
    conflictsWith: texts(rule, "conflictsWith", owner),
  };
}

function parseDetection(value: unknown, owner: string): RuleDetection {
  const detection = asRecord(value);
  const where = `${owner} detection`;
  switch (detection.kind) {
    case "runtime-flag":
      return { kind: "runtime-flag", flags: texts(detection, "flags", where, 1) };
    case "dependency": {
      const versions = text(detection, "versions", where);
      if (semver.validRange(versions) === null) {
        throw new RulePackError(`${where} has an invalid version range.`);
      }
      return { kind: "dependency", package: text(detection, "package", where), versions };
    }
    case "native-addon":
      return { kind: "native-addon" };
    case "tool":
      return { kind: "tool", name: text(detection, "name", where) };
    case "project-file":
      return { kind: "project-file", names: texts(detection, "names", where, 1) };
    case "source-code":
    case "manual":
      return { kind: detection.kind, target: text(detection, "target", where) };
    default:
      throw new RulePackError(`${where} has an unsupported kind.`);
  }
}

function text(record: Record<string, unknown>, key: string, owner: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new RulePackError(`${owner} needs a text value for "${key}".`);
  }
  return value;
}

function texts(record: Record<string, unknown>, key: string, owner: string, minimum = 0): string[] {
  const value = record[key] ?? [];
  if (!Array.isArray(value) || value.length < minimum) {
    throw new RulePackError(`${owner} needs a list for "${key}".`);
  }
  return value.map((item: unknown) => text({ [key]: item }, key, owner));
}

function releases(record: Record<string, unknown>, key: string, owner: string): string[] {
  const versions = texts(record, key, owner, 1);
  if (versions.some((version) => semver.valid(version) !== version || semver.prerelease(version) !== null)) {
    throw new RulePackError(`${owner} needs exact releases for "${key}".`);
  }
  return versions;
}

function choice<T extends string>(
  record: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  owner: string,
): T {
  const value = allowed.find((item) => item === record[key]);
  if (value === undefined) {
    throw new RulePackError(`${owner} has an invalid value for "${key}".`);
  }
  return value;
}
