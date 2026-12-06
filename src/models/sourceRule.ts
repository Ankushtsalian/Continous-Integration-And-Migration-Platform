import type { RuleLevel } from "./migrationRule";

export type ArgumentKind = "string" | "number" | "array" | "object" | "function" | "unknown";

/** Conditions on the arguments of a call. All given conditions must hold. */
export interface CallCondition {
  readonly minArguments?: number;
  readonly maxArguments?: number;
  /** Position of the argument that the conditions below look at. */
  readonly argument?: number;
  readonly kinds?: readonly ArgumentKind[];
  /** The argument is one of these string literals. */
  readonly values?: readonly string[];
  /** The argument is an object literal with this property. */
  readonly property?: string;
  readonly propertyValues?: readonly (string | boolean)[];
  readonly propertyExcept?: readonly (string | boolean)[];
  /** The argument is not a function of a Node.js module that takes a callback. */
  readonly notNodeCallback?: true;
}

export type SourceMatch =
  /**
   * A Node.js API reached through any import form. Names are paths inside the
   * module, such as `promises.rmdir`. Module `global` means global variables.
   * `invoke` is a call with or without `new`; `call` is a call without `new`. `assign` is
   * `api = value`, and `when` looks at the value with `kinds` and `values`.
   */
  | {
      readonly kind: "member";
      readonly module: string;
      readonly names: readonly string[];
      readonly use: "any" | "invoke" | "call" | "assign";
      readonly when?: CallCondition;
    }
  /** An import or require of a built-in module. */
  | { readonly kind: "module"; readonly names: readonly string[] }
  /** A property with this name on any object. Always only a possible match. */
  | { readonly kind: "property"; readonly names: readonly string[] }
  /** A string literal with this exact value. Always only a possible match. */
  | { readonly kind: "string"; readonly values: readonly string[] }
  /** `import ... assert { type: "json" }`. */
  | { readonly kind: "import-assertion" }
  /** An import or require of a folder of a package, such as `pkg/lib/`: its name ends with a slash. */
  | { readonly kind: "folder-import" };

export type SourceFixAction =
  /** Use another member of the same module. `to` replaces the last part of the name. */
  | {
      readonly kind: "rename";
      readonly to: string;
      /** Remove `new` in front of the call. */
      readonly dropNew?: true;
      readonly addOption?: { readonly argument: number; readonly property: string; readonly value: string };
    }
  /** Call a global function with the same arguments. Drops `new`. */
  | {
      readonly kind: "call";
      readonly to: string;
      readonly minArguments: number;
      readonly maxArguments: number;
      /** The function can also be passed around as a value. */
      readonly asValue: boolean;
    }
  /** Replace the call by an expression in which `$1` is the first argument. */
  | {
      readonly kind: "expression";
      readonly template: string;
      /** The template repeats the argument, which can be a property such as `a.b`. */
      readonly repeatProperties?: true;
    }
  /** Change the arguments of the call. Positions count from 0 in the original call. */
  | {
      readonly kind: "arguments";
      readonly rename?: string;
      /** `$1` stands for the argument: `String($1)` or `(name) => $1(!name)`. */
      readonly wrap?: { readonly argument: number; readonly template: string };
      readonly insert?: { readonly argument: number; readonly value: string };
      readonly set?: { readonly argument: number; readonly property: string; readonly value: string };
    }
  /** Remove a call that stands alone. */
  | { readonly kind: "remove-call" }
  /** Read another value instead. */
  | { readonly kind: "value"; readonly to: string }
  /** Replace a check whether the value is missing, such as `!value`. */
  | { readonly kind: "absence"; readonly to: string }
  /** Call a method instead of reading a property. */
  | { readonly kind: "getter"; readonly to: string }
  /** Use `new URL()` and the matching properties of its result. */
  | { readonly kind: "url-parse" }
  /** Load another module, or a property of it. */
  | { readonly kind: "module"; readonly to: string; readonly property?: string }
  /** Use a function that is added to the file. It takes the same arguments as the API. */
  | { readonly kind: "helper"; readonly code: string }
  | { readonly kind: "add-new" }
  | { readonly kind: "import-attribute" };

export interface SourceFix {
  readonly action: SourceFixAction;
  readonly risk: RuleLevel;
  readonly confidence: RuleLevel;
  /** First releases that have the replacement, with the same meaning as `effectiveIn`. */
  readonly availableSince: readonly string[];
  readonly note?: string;
}

export interface SourcePattern {
  readonly match: SourceMatch;
  readonly certainty: "certain" | "possible";
  /** Absent when a person has to make the change. Always high risk for a possible match. */
  readonly fix?: SourceFix;
}

/** Finds uses of one changed API in source code and, where it is safe, replaces them. */
export interface SourceRule {
  readonly id: string;
  readonly title: string;
  /** Ids of migration rules, or a DEP code for all rules of that deprecation. */
  readonly appliesTo: readonly string[];
  /** Whether finding nothing means that analyzed files do not use the API directly. */
  readonly complete: boolean;
  /** What a person has to do, for uses without an automatic change. */
  readonly guidance: string;
  /** The first matching pattern decides. */
  readonly patterns: readonly SourcePattern[];
  /** Code before and after the fix. A rule from outside CIMP needs one for each fix. */
  readonly examples?: readonly RuleExample[];
  /** Code that looks similar, which the rule must leave alone. */
  readonly unchanged?: readonly string[];
}

/** Code in which a rule must find something, and the code that its fix must give. */
export interface RuleExample {
  readonly before: string;
  readonly after: string;
}

/** What shows that the fixes of a rule do what they promise. */
export interface FixEvidence {
  readonly examples: number;
  readonly unchanged: number;
  /** Variants of the examples that CIMP made itself, in which the API is not the one of Node.js. */
  readonly contextChecks: number;
  /** Empty if the rule passed everything. */
  readonly problems: readonly string[];
}

/** How someone solved it before, for a change that no rule can make. */
export interface KnownSolution {
  /** Like `SourceRule.appliesTo`. */
  readonly appliesTo: string;
  readonly text: string;
}

export interface SourceRulePack {
  readonly id: string;
  readonly title: string;
  readonly rules: readonly SourceRule[];
  readonly solutions: readonly KnownSolution[];
}
