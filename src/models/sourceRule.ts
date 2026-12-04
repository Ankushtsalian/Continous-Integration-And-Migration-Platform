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
}

export type SourceMatch =
  /**
   * A Node.js API reached through any import form. Names are paths inside the
   * module, such as `promises.rmdir`. Module `global` means global variables.
   * `invoke` is a call with or without `new`; `call` is a call without `new`.
   */
  | {
      readonly kind: "member";
      readonly module: string;
      readonly names: readonly string[];
      readonly use: "any" | "invoke" | "call";
      readonly when?: CallCondition;
    }
  /** An import or require of a built-in module. */
  | { readonly kind: "module"; readonly names: readonly string[] }
  /** A property with this name on any object. Always only a possible match. */
  | { readonly kind: "property"; readonly names: readonly string[] }
  /** A string literal with this exact value. Always only a possible match. */
  | { readonly kind: "string"; readonly values: readonly string[] }
  /** `import ... assert { type: "json" }`. */
  | { readonly kind: "import-assertion" };

export type SourceFixAction =
  /** Use another member of the same module. `to` replaces the last part of the name. */
  | {
      readonly kind: "rename";
      readonly to: string;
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
  | { readonly kind: "expression"; readonly template: string }
  /** Load another module, or a property of it. */
  | { readonly kind: "module"; readonly to: string; readonly property?: string }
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
  /** Absent when a person has to make the change. */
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
}

export interface SourceRulePack {
  readonly id: string;
  readonly title: string;
  readonly rules: readonly SourceRule[];
}
