import type { FixEvidence, RuleExample, SourceRule } from "../models/sourceRule";
import { GLOBAL_MODULES } from "./parser/nodeApiResolver";
import { analyzeSample, testExample } from "./testExample";

/** A sample with the file name it is tested as. Without one, as JavaScript and then as TypeScript. */
export interface EvidenceSamples {
  readonly examples: readonly (RuleExample & { readonly file?: string })[];
  readonly unchanged: readonly { readonly text: string; readonly file?: string }[];
}

interface ContextProbe {
  readonly text: string;
  /** Says what the fix did wrong if it changes the probe. */
  readonly failure: string;
}

/**
 * Proves the three things that an automatic fix promises: it gives the expected code, it
 * leaves similar code alone, and it looks at what a name means, not at the text. For the
 * last one it makes its own variants of each example, in which the same text is no longer
 * the API of Node.js: a local file instead of the module, a local variable instead of the
 * global, and the code inside a comment. A fix must change none of them.
 */
export async function checkEvidence(rule: SourceRule, samples?: EvidenceSamples): Promise<FixEvidence> {
  const { examples, unchanged }: EvidenceSamples = samples ?? {
    examples: rule.examples ?? [],
    unchanged: (rule.unchanged ?? []).map((text) => ({ text })),
  };
  const problems: string[] = [];
  const fixes = rule.patterns.flatMap(({ fix }, index) => (fix ? [{ fix, index }] : []));
  if (fixes.length > 0 && examples.length === 0) {
    problems.push("An automatic fix needs at least one example of the code before and after it.");
  }

  for (const [number, example] of examples.entries()) {
    const problem = await testExample(rule, example, example.file);
    if (problem !== undefined) {
      problems.push(`Example ${number + 1}: ${problem}`);
    }
  }

  for (const [number, { text, file }] of unchanged.entries()) {
    const result = await analyzeSample(rule, text, file);
    if (!result) {
      problems.push(`Unchanged code ${number + 1} is not valid code.`);
    } else if (result.analysis.changes.length > 0) {
      problems.push(`Unchanged code ${number + 1} would be changed.`);
    }
  }

  // Each fix needs an example that only it changes: the first matching pattern decides.
  for (const { fix, index } of fixes) {
    let used = false;
    for (const example of examples) {
      const [without, withIt] = await Promise.all([
        countChanges({ ...rule, patterns: rule.patterns.slice(0, index) }, example.before, example.file),
        countChanges({ ...rule, patterns: rule.patterns.slice(0, index + 1) }, example.before, example.file),
      ]);
      if (withIt > without) {
        used = true;
        break;
      }
    }
    if (!used && examples.length > 0) {
      problems.push(`Fix ${index + 1} ("${fix.action.kind}") has no example that uses it.`);
    }
  }

  let contextChecks = 0;
  if (fixes.length > 0) {
    for (const example of examples) {
      for (const probe of contextProbes(rule, example.before)) {
        const result = await analyzeSample(rule, probe.text, example.file);
        // A variant that does not parse proves nothing, so it does not count.
        if (!result) {
          continue;
        }
        contextChecks += 1;
        if (result.analysis.changes.length > 0) {
          problems.push(`Context check: the fix ${probe.failure}.`);
        }
      }
    }
  }

  return { examples: examples.length, unchanged: unchanged.length, contextChecks, problems: [...new Set(problems)] };
}

async function countChanges(rule: SourceRule, text: string, file?: string): Promise<number> {
  if (rule.patterns.length === 0) {
    return 0;
  }
  return (await analyzeSample(rule, text, file))?.analysis.changes.length ?? 0;
}

/** Variants of the code in which the API that the rule looks for is not the one of Node.js. */
export function contextProbes(rule: SourceRule, text: string): ContextProbe[] {
  const probes: ContextProbe[] = [];
  const modules = new Set<string>();
  const globals = new Set<string>();
  for (const { match } of rule.patterns) {
    if (match.kind === "module") {
      match.names.forEach((name) => modules.add(name));
    } else if (match.kind === "member" && match.module === "global") {
      match.names.forEach((name) => globals.add(name.split(".")[0]));
    } else if (match.kind === "member") {
      modules.add(match.module);
    }
  }
  // The resolver takes some globals for a module, such as Buffer for require('buffer').Buffer.
  for (const [name, { module }] of Object.entries(GLOBAL_MODULES)) {
    if (modules.has(module)) {
      globals.add(name);
    }
  }

  // One variant in which nothing is the API any more: a module could stand in for a global.
  let neutral = text;
  const replaced: string[] = [];
  for (const module of modules) {
    const specifier = new RegExp(`(['"\`])(?:node:)?${escape(module)}(/[\\w/.-]+)?\\1`, "g");
    const next = neutral.replace(specifier, (_, quote: string, rest = "") => `${quote}./${local(module)}${rest}${quote}`);
    if (next !== neutral) {
      replaced.push(`"${module}"`);
      neutral = next;
    }
  }
  const shadowed = [...globals];
  // A function body cannot contain imports, so globals are shadowed only in code without them.
  const canShadow = shadowed.length > 0 && !/^\s*(?:import\b(?!\s*\()|export\b)/m.test(text);
  if (canShadow) {
    // `globalThis.process` cannot be shadowed, so it becomes a property of another object.
    const viaGlobal = new RegExp(`\\b(?:globalThis|global)\\.(?=(?:${shadowed.map(escape).join("|")})\\b)`, "g");
    neutral = `function probe(${shadowed.join(", ")}) {\n${neutral.replace(viaGlobal, "scope.").replace(/\n$/, "")}\n}\n`;
  }
  if (neutral !== text && (shadowed.length === 0 || canShadow)) {
    probes.push({
      text: neutral,
      failure: `changes code in which ${[
        ...(replaced.length > 0 ? [`${replaced.join(", ")} ${replaced.length === 1 ? "is a file" : "are files"} of the project`] : []),
        ...(canShadow ? [`${shadowed.map((name) => `"${name}"`).join(", ")} ${shadowed.length === 1 ? "is a local variable" : "are local variables"}`] : []),
      ].join(" and ")}`,
    });
  }

  if (!text.includes("*/")) {
    probes.push({ text: `/*\n${text}${text.endsWith("\n") ? "" : "\n"}*/\n`, failure: "changes code inside a comment" });
  }
  return probes;
}

/** A name that no built-in module has. */
function local(module: string): string {
  return `${module.replace(/[^\w]/g, "-")}-local`;
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
