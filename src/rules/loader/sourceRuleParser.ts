import type {
  ArgumentKind,
  CallCondition,
  RuleExample,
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
/**
 * A literal, an object with one number, or the callback that throws an error, which
 * functions of fs used when there was no callback.
 */
const LITERAL = /^(?:true|false|\d+|'[^'\\]*'|\{ [A-Za-z]+: \d+ \}|\(error\) => \{ if \(error\) throw error; \})$/;
const COMPARISON = /^[A-Za-z][\w.]* === [A-Za-z][\w.]*$/;
/** `String($1)` or `(name) => $1(!name)`. */
const WRAPPER = /^(?:[A-Z]\w*\(\$1\)|\(([a-z]\w*)\) => \$1\(!\1\))$/;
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
  const solutions = pack.solutions ?? [];
  if (!Array.isArray(solutions)) {
    throw new RulePackError(`Source rule pack ${id} needs a list for "solutions".`);
  }
  return {
    id,
    title: text(pack, "title", `Source rule pack ${id}`),
    rules: pack.rules.map((rule) => parseRule(rule, id, pack.example)),
    solutions: solutions.map(asRecord).map((solution) => ({
      appliesTo: text(solution, "appliesTo", `A solution in ${id}`),
      text: text(solution, "text", `A solution in ${id}`),
    })),
  };
}

function parseRule(value: unknown, packId: string, packExample: unknown): SourceRule {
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
    // Learned packs from before 0.19.0 keep their one example next to the rules.
    examples: parseExamples(rule.examples ?? (packExample === undefined ? [] : [packExample]), owner),
    unchanged: texts(rule, "unchanged", owner),
  };
}

const MAX_SAMPLES = 20;

function parseExamples(value: unknown, owner: string): RuleExample[] {
  if (!Array.isArray(value) || value.length > MAX_SAMPLES) {
    throw new RulePackError(`${owner} needs a list of at most ${MAX_SAMPLES} examples.`);
  }
  return value.map((item) => {
    const example = asRecord(item);
    return { before: text(example, "before", `${owner} example`), after: text(example, "after", `${owner} example`) };
  });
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
  if (!fits(match, fix.action)) {
    throw new RulePackError(`${owner} has a fix that does not fit its match.`);
  }
  if (certainty === "possible" && fix.risk !== "high") {
    // The question before an automatic change names the high-risk ones.
    throw new RulePackError(`${owner} has a fix for a possible match, which must be high risk.`);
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
      const use = choice(match, "use", ["any", "invoke", "call", "assign"] as const, where);
      if (match.when !== undefined && use === "any") {
        throw new RulePackError(`${where} has a condition, which needs "invoke", "call" or "assign".`);
      }
      const onValue = ["kinds", "values"];
      if (use === "assign" && Object.keys(asRecord(match.when ?? {})).some((key) => !onValue.includes(key))) {
        // An assignment has one value and no arguments.
        throw new RulePackError(`${where} assigns, so its condition can only have kinds and values.`);
      }
      return {
        kind: "member",
        module: text(match, "module", where),
        names,
        use,
        ...(match.when === undefined ? {} : { when: parseCondition(match.when, where, use === "assign") }),
      };
    }
    case "module":
    case "property":
      return { kind: match.kind, names: texts(match, "names", where, 1) };
    case "string":
      return { kind: "string", values: texts(match, "values", where, 1) };
    case "import-assertion":
    case "folder-import":
      return { kind: match.kind };
    default:
      throw new RulePackError(`${where} has an unsupported kind.`);
  }
}

function parseCondition(value: unknown, owner: string, isAssignment = false): CallCondition {
  const condition = asRecord(value);
  const where = `${owner} condition`;
  const known = [
    "minArguments",
    "maxArguments",
    "argument",
    "kinds",
    "values",
    "property",
    "propertyValues",
    "propertyExcept",
    "notNodeCallback",
  ];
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
  // The value of an assignment is the only one, so it needs no position.
  if (!isAssignment && condition.argument === undefined && ["kinds", "values", "property", "notNodeCallback"].some((key) => condition[key] !== undefined)) {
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
    ...(flag(condition, "notNodeCallback", false, where) ? { notNodeCallback: true as const } : {}),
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
      const base = {
        kind: "rename",
        to: namePath(action, "to", owner),
        ...(flag(action, "dropNew", false, owner) ? { dropNew: true as const } : {}),
      } as const;
      if (action.addOption === undefined) {
        return base;
      }
      const option = asRecord(action.addOption);
      return {
        ...base,
        addOption: {
          argument: count(option, "argument", owner),
          property: namePath(option, "property", owner),
          value: literal(option, "value", owner),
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
      return {
        kind: "expression",
        template: text(action, "template", owner),
        ...(flag(action, "repeatProperties", false, owner) ? { repeatProperties: true as const } : {}),
      };
    case "helper":
      // The analyzer checks the code, like templates.
      return { kind: "helper", code: text(action, "code", owner).trim() };
    case "arguments":
      return parseArgumentAction(action, owner);
    case "remove-call":
    case "url-parse":
      return { kind: action.kind };
    case "value":
    case "getter":
      return { kind: action.kind, to: namePath(action, "to", owner) };
    case "absence": {
      const to = text(action, "to", owner);
      if (!COMPARISON.test(to)) {
        throw new RulePackError(`${owner} needs a comparison of two names for "to".`);
      }
      return { kind: "absence", to };
    }
    case "module":
      return {
        kind: "module",
        to: moduleName(action, owner),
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

function parseArgumentAction(action: Record<string, unknown>, owner: string): SourceFixAction {
  const wrap = asRecord(action.wrap);
  const insert = asRecord(action.insert);
  const set = asRecord(action.set);
  if (action.wrap !== undefined && !WRAPPER.test(text(wrap, "template", owner))) {
    throw new RulePackError(`${owner} has an unsupported template.`);
  }
  const result = {
    kind: "arguments",
    ...(action.rename === undefined ? {} : { rename: namePath(action, "rename", owner) }),
    ...(action.wrap === undefined
      ? {}
      : { wrap: { argument: count(wrap, "argument", owner), template: text(wrap, "template", owner) } }),
    ...(action.insert === undefined
      ? {}
      : { insert: { argument: count(insert, "argument", owner), value: literal(insert, "value", owner) } }),
    ...(action.set === undefined
      ? {}
      : {
          set: {
            argument: count(set, "argument", owner),
            property: namePath(set, "property", owner),
            value: literal(set, "value", owner),
          },
        }),
  } as const;
  if (Object.keys(result).length === 1) {
    throw new RulePackError(`${owner} changes nothing.`);
  }
  return result;
}

function fits(match: SourceMatch, action: SourceFixAction): boolean {
  if (match.kind === "member" && match.use === "assign") {
    // Only found. No fix knows how to change an assignment.
    return false;
  }
  switch (action.kind) {
    case "module":
      return match.kind === "module";
    case "import-attribute":
      return match.kind === "import-assertion";
    case "add-new":
      return match.kind === "member" && match.use === "call";
    case "rename": {
      const needsCall = action.addOption !== undefined || action.dropNew === true;
      return match.kind === "member"
        ? !needsCall || match.use !== "any"
        : (match.kind === "property" || match.kind === "string") && !needsCall;
    }
    case "helper":
      // Every use has to change, so that nothing imports the old name any more.
      return match.kind === "member" && match.use === "any";
    case "getter":
      return match.kind === "property";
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

/** A slash at the end selects a package from npm that has the name of a built-in module. */
function moduleName(record: Record<string, unknown>, owner: string): string {
  const value = text(record, "to", owner);
  if (!NAME_PATH.test(value.replace(/\/$/, ""))) {
    throw new RulePackError(`${owner} has an invalid module name.`);
  }
  return value;
}

function literal(record: Record<string, unknown>, key: string, owner: string): string {
  const value = text(record, key, owner);
  if (!LITERAL.test(value)) {
    throw new RulePackError(`${owner} has a value that is not a literal.`);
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
