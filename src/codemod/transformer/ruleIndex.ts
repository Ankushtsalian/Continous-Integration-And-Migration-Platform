import type { SourceRule } from "../../models/sourceRule";
import type { ApiReference } from "../parser/nodeApiResolver";

const NONE: readonly SourceRule[] = [];

/** Finds the few rules that can match one place, instead of trying every rule at every place. */
export class RuleIndex {
  private readonly byKey = new Map<string, SourceRule[]>();

  public constructor(rules: readonly SourceRule[]) {
    for (const rule of rules) {
      const keys = new Set(
        rule.patterns.flatMap(({ match }) => {
          switch (match.kind) {
            case "member":
              return match.names.map((name) => `member:${match.module}:${name}`);
            case "module":
            case "property":
              return match.names.map((name) => `${match.kind}:${name}`);
            case "string":
              return match.values.map((value) => `string:${value}`);
            case "import-assertion":
              return ["import-assertion:"];
          }
        }),
      );
      for (const key of keys) {
        const found = this.byKey.get(key);
        if (found) {
          found.push(rule);
        } else {
          this.byKey.set(key, [rule]);
        }
      }
    }
  }

  public member({ module, path }: ApiReference): readonly SourceRule[] {
    return this.byKey.get(`member:${module}:${path.join(".")}`) ?? NONE;
  }

  public named(kind: "module" | "property" | "string" | "import-assertion", value = ""): readonly SourceRule[] {
    return this.byKey.get(`${kind}:${value}`) ?? NONE;
  }
}
