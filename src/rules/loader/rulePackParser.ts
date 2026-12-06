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
import { choice, identifier, releases, RulePackError, text, texts } from "./fields";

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

/** Validates an untrusted JSON document. A pack is accepted completely or not at all. */
export function parseRulePack(document: unknown): RulePack {
  const pack = asRecord(document);
  if (pack.kind !== "rule-pack" || pack.schemaVersion !== 1) {
    throw new RulePackError("The file is not a version 1 rule pack.");
  }
  const id = identifier(pack, "id", "The rule pack");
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
  const id = identifier(rule, "id", `A rule in ${packId}`);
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
    case "old-npm-lockfile":
      return { kind: detection.kind };
    case "tool":
      return { kind: "tool", name: text(detection, "name", where) };
    case "project-file":
      return { kind: "project-file", names: texts(detection, "names", where, 1) };
    case "node-command":
      return { kind: "node-command", commands: texts(detection, "commands", where, 1) };
    case "package-exports":
      if (detection.check !== "folder-mapping") {
        throw new RulePackError(`${where} has an unsupported check.`);
      }
      return { kind: "package-exports", check: "folder-mapping" };
    case "source-code":
    case "manual":
      return { kind: detection.kind, target: text(detection, "target", where) };
    default:
      throw new RulePackError(`${where} has an unsupported kind.`);
  }
}
