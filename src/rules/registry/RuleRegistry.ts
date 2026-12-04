import type { MigrationRule, RulePack } from "../../models/migrationRule";
import type { SourceRule, SourceRulePack } from "../../models/sourceRule";
import { RulePackError } from "../loader/fields";
import { appliesBetween } from "../matcher/versionWindow";

export interface RuleMatch {
  /** Required rules come before the rules that need them. */
  readonly rules: readonly MigrationRule[];
  /** Pairs that both apply although they declare that they conflict. */
  readonly conflicts: readonly (readonly [MigrationRule, MigrationRule])[];
}

/** Holds all rules and answers which apply to a version pair. Knows no specific version. */
export class RuleRegistry {
  public readonly sourceRules: readonly SourceRule[];
  private readonly byId: ReadonlyMap<string, MigrationRule>;
  private readonly sourceRulesById = new Map<string, SourceRule[]>();
  private readonly solutionsById = new Map<string, string[]>();

  public constructor(
    public readonly packs: readonly RulePack[],
    sourcePacks: readonly SourceRulePack[] = [],
  ) {
    const byId = new Map<string, MigrationRule>();
    const packIds = new Set<string>();
    for (const pack of packs) {
      if (packIds.has(pack.id)) {
        throw new RulePackError(`Rule pack ${pack.id} is loaded twice.`);
      }
      packIds.add(pack.id);
      for (const rule of pack.rules) {
        const existing = byId.get(rule.id);
        if (existing) {
          throw new RulePackError(`Rule ${rule.id} is defined in both ${existing.packId} and ${pack.id}.`);
        }
        byId.set(rule.id, rule);
      }
    }
    this.byId = byId;
    for (const rule of byId.values()) {
      for (const reference of [...rule.requires, ...rule.supersedes, ...rule.conflictsWith]) {
        if (!byId.has(reference) || reference === rule.id) {
          throw new RulePackError(`Rule ${rule.id} refers to ${reference}, which is not another loaded rule.`);
        }
      }
    }
    // Also rejects circular requirements.
    this.order([...byId.values()]);

    this.sourceRules = sourcePacks.flatMap((pack) => pack.rules);
    const sourceIds = new Set<string>();
    for (const sourceRule of this.sourceRules) {
      if (sourceIds.has(sourceRule.id)) {
        throw new RulePackError(`Source rule ${sourceRule.id} is defined twice.`);
      }
      sourceIds.add(sourceRule.id);
      for (const reference of sourceRule.appliesTo) {
        for (const id of this.resolve(reference, `Source rule ${sourceRule.id}`)) {
          this.sourceRulesById.set(id, [...(this.sourceRulesById.get(id) ?? []), sourceRule]);
        }
      }
    }
    for (const { id: packId, solutions } of sourcePacks) {
      for (const { appliesTo, text } of solutions) {
        for (const id of this.resolve(appliesTo, `A solution in ${packId}`)) {
          this.solutionsById.set(id, [...(this.solutionsById.get(id) ?? []), text]);
        }
      }
    }
  }

  /** How a change was solved before. */
  public solutionsFor(ruleId: string): readonly string[] {
    return this.solutionsById.get(ruleId) ?? [];
  }

  /** The source rules that detect a migration rule in code. */
  public sourceRulesFor(ruleId: string): readonly SourceRule[] {
    return this.sourceRulesById.get(ruleId) ?? [];
  }

  public get rules(): readonly MigrationRule[] {
    return [...this.byId.values()];
  }

  public match(sourceRelease: string, targetRelease: string): RuleMatch {
    const applicable = this.rules.filter((rule) => appliesBetween(rule, sourceRelease, targetRelease));
    const superseded = new Set(applicable.flatMap((rule) => rule.supersedes));
    const rules = this.order(applicable.filter((rule) => !superseded.has(rule.id)));
    const present = new Map(rules.map((rule) => [rule.id, rule]));
    const conflicts = rules.flatMap((rule) =>
      rule.conflictsWith.flatMap((id) => {
        const other = present.get(id);
        // Report a mutual declaration once.
        return other && !(other.conflictsWith.includes(rule.id) && other.id < rule.id) ? [[rule, other] as const] : [];
      }),
    );
    return { rules, conflicts };
  }

  /** A DEP code stands for every stage of that deprecation. */
  private resolve(reference: string, owner: string): readonly string[] {
    const ids = this.byId.has(reference)
      ? [reference]
      : /^DEP\d{4}$/.test(reference)
        ? [...this.byId.keys()].filter((id) => id.startsWith(`${reference}-`))
        : [];
    if (ids.length === 0) {
      throw new RulePackError(`${owner} refers to ${reference}, which is not a loaded rule.`);
    }
    return ids;
  }

  /** Stable order by severity and id, with requirements moved ahead of their dependents. */
  public order(rules: readonly MigrationRule[]): MigrationRule[] {
    const severity = { breaking: 0, warning: 1, info: 2 } as const;
    const included = new Map(rules.map((rule) => [rule.id, rule]));
    const result: MigrationRule[] = [];
    const state = new Map<string, "visiting" | "done">();
    const visit = (rule: MigrationRule): void => {
      const current = state.get(rule.id);
      if (current === "done") {
        return;
      }
      if (current === "visiting") {
        throw new RulePackError(`Rule ${rule.id} is part of a circular requirement.`);
      }
      state.set(rule.id, "visiting");
      for (const id of rule.requires) {
        const required = included.get(id);
        if (required) {
          visit(required);
        }
      }
      state.set(rule.id, "done");
      result.push(rule);
    };
    [...rules]
      .sort((left, right) => severity[left.severity] - severity[right.severity] || (left.id < right.id ? -1 : 1))
      .forEach(visit);
    return result;
  }
}
