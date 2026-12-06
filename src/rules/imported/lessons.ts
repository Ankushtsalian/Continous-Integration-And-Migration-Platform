import type { RuleExample } from "../../core/contracts";
import type { RulePack } from "../../models/migrationRule";
import type { SourceRulePack } from "../../models/sourceRule";
import { asRecord, isRecord, unique } from "../../utils/guards";
import { hashText } from "../../utils/hash";
import { RulePackError, text, texts } from "../loader/fields";
import { parsePack } from "../loader/rulePackLoader";
import type { RuleRegistry } from "../registry/RuleRegistry";

/** Each lesson is a rule pack of its own, so that one that no longer fits does not affect the others. */
const PREFIX = "learned/";
const MAX_LESSONS = 100;
const MAX_SOLUTION = 800;
const MAX_EXAMPLE = 4_000;
const MAX_UNCHANGED = 5;

export interface Lesson {
  readonly ruleId: string;
  readonly document: unknown;
  readonly pack: RulePack | SourceRulePack;
  readonly solution: string;
  /** Present if the lesson is a rule, and not only a description. */
  readonly example?: RuleExample;
}

export interface LessonProblem {
  readonly lesson: string;
  readonly reason: string;
}

export function isLearned(packId: string): boolean {
  return packId.startsWith(PREFIX);
}

/** Up to version 0.17.2, a lesson was named after the stage of its deprecation, such as DEP0053-runtime. */
const STAGED = /^learned\/(DEP\d{4})-[\w-]+\/([^/]+)$/;

/** The name that a learned pack has now. The same fix for each stage of a deprecation is one pack. */
export function learnedPackId(packId: string): string {
  const staged = STAGED.exec(packId);
  return staged ? `${PREFIX}${staged[1]}/${staged[2]}` : packId;
}

/** A pack from before 0.17.3 with its current name, or undefined if it has that name already. */
export function withoutStage(document: unknown): { readonly document: unknown; readonly pack: RulePack | SourceRulePack } | undefined {
  const old = asRecord(document);
  const id = typeof old.id === "string" ? learnedPackId(old.id) : undefined;
  if (id === undefined || id === old.id) {
    return undefined;
  }
  const renamed = {
    ...old,
    id,
    title: typeof old.title === "string" ? apiTitle(old.title) : old.title,
    rules: Array.isArray(old.rules)
      ? old.rules.map((rule: unknown) => ({ ...asRecord(rule), id, title: apiTitle(String(asRecord(rule).title ?? "")) }))
      : old.rules,
  };
  return { document: renamed, pack: parsePack(renamed) };
}

/** "`util.isObject()`: end of life" names one stage; "`util.isObject()`" names all. */
function apiTitle(title: string): string {
  return title.replace(/: (?:deprecated|end of life|removed|documentation-only|runtime)\b.*$/i, "") || title;
}

/**
 * Reads the fixes that an assistant wrote down. They become ordinary rule packs, with
 * the same checks. Nothing here is trusted: a fix is always high risk.
 */
export function readLessons(
  content: string,
  registry: RuleRegistry,
): { lessons: Lesson[]; problems: LessonProblem[]; covered: ReadonlySet<string> } {
  let document: unknown;
  try {
    document = JSON.parse(content);
  } catch {
    return { lessons: [], problems: [{ lesson: "file", reason: "It is not valid JSON." }], covered: new Set() };
  }
  if (!Array.isArray(document) || document.length > MAX_LESSONS) {
    return {
      lessons: [],
      problems: [{ lesson: "file", reason: `It must be a list of at most ${MAX_LESSONS} lessons.` }],
      covered: new Set(),
    };
  }
  const lessons: Lesson[] = [];
  const problems: LessonProblem[] = [];
  const covered = new Set<string>();
  document.forEach((value: unknown, index) => {
    const lesson = asRecord(value);
    if (typeof lesson.rule === "string") {
      covered.add(lesson.rule);
    }
    try {
      if (lesson.skip === undefined) {
        lessons.push(readLesson(lesson, registry));
      } else {
        text(lesson, "skip", "The lesson");
      }
    } catch (error) {
      if (!(error instanceof RulePackError)) {
        throw error;
      }
      problems.push({ lesson: String(index + 1), reason: error.message });
    }
  });
  return { lessons, problems, covered };
}

function readLesson(lesson: Record<string, unknown>, registry: RuleRegistry): Lesson {
  const ruleId = text(lesson, "rule", "The lesson");
  const rule = registry.rules.find(({ id }) => id === ruleId);
  if (!rule) {
    throw new RulePackError(`There is no rule ${ruleId}. Use the id from the task.`);
  }
  const solution = limited(lesson, "solution", MAX_SOLUTION);
  // The same API usually has several rules, from the first warning to the removal.
  const deprecation = /^DEP\d{4}(?=-)/.exec(ruleId)?.[0] ?? ruleId;
  const title = deprecation === ruleId ? rule.title : apiTitle(rule.title);
  const common = { schemaVersion: 1, kind: "source-rule-pack", technology: "nodejs", title };
  if (lesson.match === undefined) {
    if (lesson.fix !== undefined) {
      throw new RulePackError('A fix needs a "match".');
    }
    const packDocument = {
      ...common,
      id: `${PREFIX}${deprecation}/solution`,
      rules: [],
      solutions: [{ appliesTo: deprecation, text: solution }],
    };
    return { ruleId, document: packDocument, pack: parsePack(packDocument), solution };
  }
  if (rule.detection.kind !== "source-code") {
    throw new RulePackError(`${ruleId} is not about source code. Leave out "match" and "fix".`);
  }
  const example = { before: limited(lesson, "before", MAX_EXAMPLE), after: limited(lesson, "after", MAX_EXAMPLE) };
  const unchanged = lesson.unchanged === undefined ? [] : texts(lesson, "unchanged", "The lesson");
  if (unchanged.length > MAX_UNCHANGED || unchanged.some((item) => item.length > MAX_EXAMPLE)) {
    throw new RulePackError(`"unchanged" has more than ${MAX_UNCHANGED} pieces of code, or one is too long.`);
  }
  // Named after the deprecation, so that a lesson for the warning and one for the removal are one pack.
  const id = `${PREFIX}${deprecation}/${hashText(JSON.stringify(lesson.match)).slice(0, 12)}`;
  const known = registry.sourceRulesFor(ruleId).flatMap(({ appliesTo }) => appliesTo);
  const packDocument = {
    ...common,
    id,
    // For CIMP before 0.19.0, which reads the example here.
    example,
    rules: [
      {
        id,
        title,
        // Also what the existing rules for this API stand for, so that the fix takes their place.
        appliesTo: unique([deprecation, ...known]),
        // Says that finding nothing is an answer, so that nobody has to search again.
        complete: lesson.complete ?? false,
        guidance: solution,
        examples: [example],
        ...(unchanged.length === 0 ? {} : { unchanged }),
        patterns: [
          {
            match: lesson.match,
            ...(lesson.certainty === undefined ? {} : { certainty: lesson.certainty }),
            ...(lesson.fix === undefined
              ? {}
              : { fix: { ...(isRecord(lesson.fix) ? lesson.fix : {}), risk: "high", confidence: "medium" } }),
          },
        ],
      },
    ],
    // For places that the fix cannot change.
    solutions: [{ appliesTo: deprecation, text: solution }],
  };
  return { ruleId, document: packDocument, pack: parsePack(packDocument), solution, example };
}

function limited(lesson: Record<string, unknown>, key: string, maximum: number): string {
  const value = text(lesson, key, "The lesson");
  if (value.length > maximum) {
    throw new RulePackError(`"${key}" has more than ${maximum} characters.`);
  }
  return value;
}
