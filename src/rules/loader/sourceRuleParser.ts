import type {
  ArgumentKind,
  CallCondition,
  SourceFix,
  SourceFixAction,
  SourceMatch,
  SourcePattern,
  SourceRule,
  SourceRulePack,
} from "../../models/sourceRule";
import { asRecord, isRecord } from "../../utils/guards";
import { choice, identifier, releases, RulePackError, text, texts } from "./fields";

const LEVELS = ["high", "medium", "low"] as const;
const ARGUMENT_KINDS: readonly ArgumentKind[] = ["string", "number", "array", "object", "function", "unknown"];
const NAME_PATH = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/;

/** Validates an untrusted JSON document. A pack is accepted completely or not at all. */
export function parseSourceRulePack(document: unknown): SourceRulePack {
  const pack = asRecord(document);
  if (pack.kind !== "source-rule-pack" || pack.schemaVersion !== 1) {
    throw new RulePackError("The file is not a version 1 source rule pack.");
  }
  const id = identifier(pack, "id", "The source rule pack");
  if (pack.technology !== "nodejs" || !Array.isArray(pack.rules)) {
    throw new RulePackError(`Source rule pack ${id} is not for Node.js or has no rules.`);
  }
  return { id, title: text(pack, "title", `Source rule pack ${id}`), rules: pack.rules.map((rule) => parseRule(rule, id)) };
}

function parseRule(value: unknown, packId: string): SourceRule {
  const rule = asRecord(value);
  const id = identifier(rule, "id", `A rule in ${packId}`);
  const owner = `Source rule ${id}`;
  if (!Array.isArray(rule.patterns) || rule.patterns.length === 0) {
    throw new RulePackError(`${owner} needs patterns.`);
  }
  return {
    id,
    title: text(rule, "title", owner),
    appliesTo: texts(rule, "appliesTo", owner, 1),
    complete: flag(rule, "complete", true, owner),
    guidance: text(rule, "guidance", owner),
    patterns: rule.patterns.map((pattern) => parsePattern(pattern, owner)),
  };
}

function parsePattern(value: unknown, owner: string): SourcePattern {
  const pattern = asRecord(value);
  const match = parseMatch(pattern.match, owner);
  const certainty =
    match.kind === "property" || match.kind === "string"
      ? "possible"
      : pattern.certainty === undefined
        ? "certain"
        : choice(pattern, "certainty", ["certain", "possible"] as const, owner);
  if (pattern.fix === undefined) {
    return { match, certainty };
  }
  const fix = parseFix(pattern.fix, owner);
  if (certainty === "possible" || !fits(match, fix.action)) {
    throw new RulePackError(`${owner} has a fix that does not fit its match.`);
  }
  return { match, certainty, fix };
}

function parseMatch(value: unknown, owner: string): SourceMatch {
  const match = asRecord(value);
  const where = `${owner} match`;
  switch (match.kind) {
    case "member": {
      const names = texts(match, "names", where, 1);
      if (names.some((name) => !NAME_PATH.test(name))) {
        throw new RulePackError(`${where} has an invalid name.`);
      }
      const use = choice(match, "use", ["any", "invoke", "call"] as const, where);
      if (match.when !== undefined && use === "any") {
        throw new RulePackError(`${where} has a condition, which needs "invoke" or "call".`);
      }
      return {
        kind: "member",
        module: text(match, "module", where),
        names,
        use,
        ...(match.when === undefined ? {} : { when: parseCondition(match.when, where) }),
      };
    }
    case "module":
    case "property":
      return { kind: match.kind, names: texts(match, "names", where, 1) };
    case "string":
      return { kind: "string", values: texts(match, "values", where, 1) };
    case "import-assertion":
      return { kind: "import-assertion" };
    default:
      throw new RulePackError(`${where} has an unsupported kind.`);
  }
}

function parseCondition(value: unknown, owner: string): CallCondition {
  const condition = asRecord(value);
  const where = `${owner} condition`;
  const known = ["minArguments", "maxArguments", "argument", "kinds", "values", "property", "propertyValues", "propertyExcept"];
  const unknownKey = Object.keys(condition).find((key) => !known.includes(key));
  if (unknownKey !== undefined) {
    // An ignored condition would make the rule match too much.
    throw new RulePackError(`${where} has an unknown key "${unknownKey}".`);
  }
  const optional = <T>(key: string, read: () => T): Record<string, T> => (condition[key] === undefined ? {} : { [key]: read() });
  const literals = (key: string): (string | boolean)[] => {
    const list = condition[key];
    if (!Array.isArray(list) || !list.every((item) => typeof item === "string" || typeof item === "boolean")) {
      throw new RulePackError(`${where} needs a list of texts or true/false for "${key}".`);
    }
    return list;
  };
  if (condition.argument === undefined && ["kinds", "values", "property"].some((key) => condition[key] !== undefined)) {
    throw new RulePackError(`${where} does not say which argument it is about.`);
  }
  const kinds = texts(condition, "kinds", where).map((kind) => choice({ kinds: kind }, "kinds", ARGUMENT_KINDS, where));
  return {
    ...optional("minArguments", () => count(condition, "minArguments", where)),
    ...optional("maxArguments", () => count(condition, "maxArguments", where)),
    ...optional("argument", () => count(condition, "argument", where)),
    ...(condition.kinds === undefined ? {} : { kinds }),
    ...optional("values", () => texts(condition, "values", where, 1)),
    ...optional("property", () => text(condition, "property", where)),
    ...optional("propertyValues", () => literals("propertyValues")),
    ...optional("propertyExcept", () => literals("propertyExcept")),
  };
}

function parseFix(value: unknown, owner: string): SourceFix {
  const fix = asRecord(value);
  const where = `${owner} fix`;
  return {
    action: parseAction(fix.action, where),
    risk: choice(fix, "risk", LEVELS, where),
    confidence: choice(fix, "confidence", LEVELS, where),
    availableSince: releases(fix, "availableSince", where),
    ...(fix.note === undefined ? {} : { note: text(fix, "note", where) }),
  };
}

function parseAction(value: unknown, owner: string): SourceFixAction {
  const action = asRecord(value);
  switch (action.kind) {
    case "rename": {
      const base = { kind: "rename", to: namePath(action, "to", owner) } as const;
      if (action.addOption === undefined) {
        return base;
      }
      const option = asRecord(action.addOption);
      const literal = text(option, "value", owner);
      if (!/^(?:true|false|\d+|'[^'\\]*')$/.test(literal)) {
        throw new RulePackError(`${owner} has an option that is not a literal.`);
      }
      return {
        ...base,
        addOption: {
          argument: count(option, "argument", owner),
          property: namePath(option, "property", owner),
          value: literal,
        },
      };
    }
    case "call":
      return {
        kind: "call",
        to: namePath(action, "to", owner),
        minArguments: count(action, "minArguments", owner),
        maxArguments: count(action, "maxArguments", owner),
        asValue: flag(action, "asValue", false, owner),
      };
    case "expression":
      // The analyzer checks the syntax, so that loading rules does not load the parser.
      return { kind: "expression", template: text(action, "template", owner) };
    case "module":
      return {
        kind: "module",
        to: namePath(action, "to", owner),
        ...(action.property === undefined ? {} : { property: namePath(action, "property", owner) }),
      };
    case "add-new":
      return { kind: "add-new" };
    case "import-attribute":
      return { kind: "import-attribute" };
    default:
      throw new RulePackError(`${owner} has an unsupported kind.`);
  }
}

function fits(match: SourceMatch, action: SourceFixAction): boolean {
  switch (action.kind) {
    case "module":
      return match.kind === "module";
    case "import-attribute":
      return match.kind === "import-assertion";
    case "add-new":
      return match.kind === "member" && match.use === "call";
    case "rename":
      return match.kind === "member" && (action.addOption === undefined || match.use !== "any");
    default:
      return match.kind === "member";
  }
}

function namePath(record: Record<string, unknown>, key: string, owner: string): string {
  const value = text(record, key, owner);
  if (!NAME_PATH.test(value)) {
    throw new RulePackError(`${owner} has an invalid name for "${key}".`);
  }
  return value;
}

function count(record: Record<string, unknown>, key: string, owner: string): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new RulePackError(`${owner} needs a whole number for "${key}".`);
  }
  return value;
}

function flag(record: Record<string, unknown>, key: string, fallback: boolean, owner: string): boolean {
  const value = record[key] ?? fallback;
  if (typeof value !== "boolean") {
    throw new RulePackError(`${owner} needs true or false for "${key}".`);
  }
  return value;
}

/** Tells the two kinds of pack apart before either is validated. */
export function isSourceRulePack(document: unknown): boolean {
  return isRecord(document) && document.kind === "source-rule-pack";
}
