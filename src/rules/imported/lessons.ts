import type { RuleExample } from "../../core/contracts";
import type { RulePack } from "../../models/migrationRule";
import type { SourceRulePack } from "../../models/sourceRule";
import { asRecord, isRecord, unique } from "../../utils/guards";
import { hashText } from "../../utils/hash";
import { RulePackError, text } from "../loader/fields";
import { parsePack } from "../loader/rulePackLoader";
import type { RuleRegistry } from "../registry/RuleRegistry";

/** Each lesson is a rule pack of its own, so that one that no longer fits does not affect the others. */
const PREFIX = "learned/";
const MAX_LESSONS = 100;
const MAX_SOLUTION = 800;
const MAX_EXAMPLE = 4_000;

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
  const common = { schemaVersion: 1, kind: "source-rule-pack", technology: "nodejs", title: rule.title };
  // The same API usually has several rules, from the first warning to the removal.
  const deprecation = /^DEP\d{4}(?=-)/.exec(ruleId)?.[0] ?? ruleId;
  if (lesson.match === undefined) {
    if (lesson.fix !== undefined) {
      throw new RulePackError('A fix needs a "match".');
    }
    const packDocument = {
      ...common,
      id: `${PREFIX}${ruleId}/solution`,
      rules: [],
      solutions: [{ appliesTo: deprecation, text: solution }],
    };
    return { ruleId, document: packDocument, pack: parsePack(packDocument), solution };
  }
  if (rule.detection.kind !== "source-code") {
    throw new RulePackError(`${ruleId} is not about source code. Leave out "match" and "fix".`);
  }
  const example = { before: limited(lesson, "before", MAX_EXAMPLE), after: limited(lesson, "after", MAX_EXAMPLE) };
  const id = `${PREFIX}${ruleId}/${hashText(JSON.stringify(lesson.match)).slice(0, 12)}`;
  const known = registry.sourceRulesFor(ruleId).flatMap(({ appliesTo }) => appliesTo);
  const packDocument = {
    ...common,
    id,
    // Not used by the rule. It shows a reader what was tested.
    example,
    rules: [
      {
        id,
        title: rule.title,
        // Also what the existing rules for this API stand for, so that the fix takes their place.
        appliesTo: unique([deprecation, ...known]),
        // Says that finding nothing is an answer, so that nobody has to search again.
        complete: lesson.complete ?? false,
        guidance: solution,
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
