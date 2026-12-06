import type { SourceRule } from "../../models/sourceRule";
import { hashText } from "../../utils/hash";
import type { ApiReference } from "../parser/nodeApiResolver";

const NONE: readonly SourceRule[] = [];

/** Finds the few rules that can match one place, instead of trying every rule at every place. */
export class RuleIndex {
  private readonly byKey = new Map<string, SourceRule[]>();
  private readonly fixKeys = new Map<SourceRule, string>();
  private names: ReadonlySet<string> | undefined;

  public constructor(private readonly rules: readonly SourceRule[]) {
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
            case "folder-import":
              return [`${match.kind}:`];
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

  /** Functions that fixes add to a file. */
  public get helperNames(): ReadonlySet<string> {
    return (this.names ??= new Set(
      this.rules.flatMap(({ patterns }) =>
        patterns.flatMap(({ fix }) =>
          fix?.action.kind === "helper" ? (/^(?:async )?function\s*\*?\s*([\w$]+)/.exec(fix.action.code)?.[1] ?? []) : [],
        ),
      ),
    ));
  }

  /** Stands for the rule with exactly its current patterns and fixes. */
  public fixKeyOf(rule: SourceRule): string {
    const key = this.fixKeys.get(rule) ?? `${rule.id}#${hashText(JSON.stringify(rule.patterns)).slice(0, 12)}`;
    this.fixKeys.set(rule, key);
    return key;
  }

  public member({ module, path }: Pick<ApiReference, "module" | "path">): readonly SourceRule[] {
    return this.byKey.get(`member:${module}:${path.join(".")}`) ?? NONE;
  }

  public named(kind: "module" | "property" | "string" | "import-assertion" | "folder-import", value = ""): readonly SourceRule[] {
    return this.byKey.get(`${kind}:${value}`) ?? NONE;
  }
}
