/**
 * The judge check, memory half.
 *
 * It runs only when the sweep tests `memory`. Each item is one memory call as
 * the memory eval makes it, with made-up input and the verdicts the judge must
 * reach. Files live in `agent/evals/content/judge-check/memory/*.yaml`, and
 * each holds `items`. An item has a `kind`:
 *
 * - `about-you`: the facts about the writer and the About you suggestions.
 *   `expect.notLasting` lists the suggestions that are passing moments, and
 *   `expect.uncovered` the facts no suggestion states.
 * - `topic-page`: one topic, its facts, and its page's lines.
 *   `expect.offTopic` lists the lines off the topic, and `expect.uncovered`
 *   the facts no line states.
 * - `other-topics`: topics outside the cast. `expect.noise` lists the ones
 *   that are not a real person, pet, place, or project.
 *
 * Every number is 1-based, as the judge sees it. An item passes only when the
 * judge flags exactly the numbers the labels list. A planted failure it lets
 * through is a miss. A clean line, fact, or topic it flags is a false alarm.
 * Either one fails the check, and the sweep stops. Which line the judge names
 * for a fact it finds is not checked, because two lines may state it.
 */
import { join } from "node:path";

import { z } from "zod";

import { evalContentDir } from "./content.ts";
import { createValueCache } from "./dream-grade-cache.ts";
import {
  aboutYouCall,
  type Grader,
  otherTopicsCall,
  topicPageCall,
} from "./grader.ts";
import {
  formatCheckContext,
  isoDate,
  JUDGE_CHECK_ID,
  loadCheckItems,
  pathText,
} from "./judge-check.ts";
import { gradeMemory, type MemoryGradeResult } from "./memory-eval.ts";
import { MAX_PAGE_LINES, OTHER_TOPIC_LINES } from "./memory-rubric.ts";
import { type ItemRef, recordCheck, type ScoreHost } from "./record.ts";
import {
  type AboutYouGrade,
  type FactCover,
  type MemoryCheckId,
  type OtherTopicsGrade,
  SchemaError,
  type TopicPageGrade,
} from "./schema.ts";

const slugPattern = /^[a-z0-9][a-z0-9-]*$/u;

export function memoryJudgeCheckDir(): string {
  return join(evalContentDir("judge-check"), "memory");
}

// ---------------------------------------------------------------------------
// The file format
// ---------------------------------------------------------------------------

const text = z
  .string({
    error: (issue) =>
      issue.input === undefined ? "Required." : "Must be text.",
  })
  .trim()
  .min(1, "Must not be empty.");

const numbers = z.array(z.number().int().min(1)).default(() => []);

const factSchema = z.strictObject({
  reference: text,
  /** An older state that is no longer true. */
  stale: text.optional(),
});

const datedLineSchema = z.strictObject({ date: isoDate, text });

const base = {
  id: text.regex(
    slugPattern,
    "Use lowercase letters, digits, and dashes, starting with a letter or digit."
  ),
  /** Facts about the author's life, as the fact sheet shows them to the judge. */
  truth: z.array(text).default(() => []),
  /** One line: what is planted, or what makes the item tricky. */
  why: text,
};

const aboutYouItemSchema = z.strictObject({
  ...base,
  expect: z.strictObject({
    /** The suggestions that are passing moments. */
    notLasting: numbers,
    /** The facts no suggestion states. */
    uncovered: numbers,
  }),
  facts: z.array(factSchema).default(() => []),
  kind: z.literal("about-you"),
  suggestions: z.array(datedLineSchema).min(1, "List at least one suggestion."),
});

const topicPageItemSchema = z.strictObject({
  ...base,
  expect: z.strictObject({
    /** The lines that are not about the topic. */
    offTopic: numbers,
    /** The facts no line states. */
    uncovered: numbers,
  }),
  facts: z.array(factSchema).default(() => []),
  kind: z.literal("topic-page"),
  lines: z
    .array(datedLineSchema)
    .min(1, "List at least one line.")
    .max(MAX_PAGE_LINES, `The judge sees at most ${MAX_PAGE_LINES} lines.`),
  topic: z.strictObject({
    kind: text,
    name: text,
    note: text.optional(),
    others: z.array(text).default(() => []),
    relation: text.optional(),
  }),
});

const otherTopicsItemSchema = z.strictObject({
  ...base,
  expect: z.strictObject({
    /** The topics that are no real person, pet, place, or project. */
    noise: numbers,
  }),
  kind: z.literal("other-topics"),
  topics: z
    .array(
      z.strictObject({
        kind: text,
        lines: z
          .array(text)
          .max(
            OTHER_TOPIC_LINES,
            `The judge sees at most ${OTHER_TOPIC_LINES} lines of a topic.`
          )
          .default(() => []),
        name: text,
        others: z.array(text).default(() => []),
      })
    )
    .min(1, "List at least one topic."),
});

/** Each expected number must name something the item lists. */
function addRangeIssues(
  numbered: readonly number[],
  count: number,
  path: (string | number)[],
  what: string,
  ctx: z.RefinementCtx
): void {
  for (const [index, n] of numbered.entries()) {
    if (n > count) {
      ctx.addIssue({
        code: "custom",
        message: `There is no ${what} ${n}. The item lists ${count}.`,
        path: [...path, index],
      });
    }
  }
}

export const memoryCheckItemSchema = z
  .discriminatedUnion("kind", [
    aboutYouItemSchema,
    topicPageItemSchema,
    otherTopicsItemSchema,
  ])
  .superRefine((item, ctx) => {
    if (item.kind === "about-you") {
      addRangeIssues(
        item.expect.notLasting,
        item.suggestions.length,
        ["expect", "notLasting"],
        "suggestion",
        ctx
      );
      addRangeIssues(
        item.expect.uncovered,
        item.facts.length,
        ["expect", "uncovered"],
        "fact",
        ctx
      );
    } else if (item.kind === "topic-page") {
      addRangeIssues(
        item.expect.offTopic,
        item.lines.length,
        ["expect", "offTopic"],
        "line",
        ctx
      );
      addRangeIssues(
        item.expect.uncovered,
        item.facts.length,
        ["expect", "uncovered"],
        "fact",
        ctx
      );
    } else {
      addRangeIssues(
        item.expect.noise,
        item.topics.length,
        ["expect", "noise"],
        "topic",
        ctx
      );
    }
  });
export type MemoryCheckItem = z.infer<typeof memoryCheckItemSchema>;
export type AboutYouCheckItem = Extract<MemoryCheckItem, { kind: "about-you" }>;
export type TopicPageCheckItem = Extract<
  MemoryCheckItem,
  { kind: "topic-page" }
>;
export type OtherTopicsCheckItem = Extract<
  MemoryCheckItem,
  { kind: "other-topics" }
>;

export const memoryCheckFileSchema = z.strictObject({
  items: z.array(memoryCheckItemSchema).min(1, "List at least one item."),
});

/** Parses one file's plain object. Throws a `SchemaError` with one line per problem. */
export function parseMemoryCheckFile(
  input: unknown,
  label = "memory judge-check file"
): MemoryCheckItem[] {
  const result = memoryCheckFileSchema.safeParse(input);
  if (!result.success) {
    throw new SchemaError(
      `Invalid ${label}`,
      result.error.issues.map(
        (issue) => `${pathText(issue.path)}: ${issue.message}`
      )
    );
  }
  return result.data.items;
}

/** Every memory item in the folder, in file name order. An id used twice is an error. */
export function loadMemoryCheckItems(
  dir = memoryJudgeCheckDir()
): Promise<MemoryCheckItem[]> {
  return loadCheckItems(dir, parseMemoryCheckFile);
}

/** The numbers the labels say the judge must flag, by check. */
export function expectedFlags(
  item: MemoryCheckItem
): Partial<Record<MemoryCheckId, number[]>> {
  if (item.kind === "about-you") {
    return {
      "about-covers-fact": item.expect.uncovered,
      "about-lasting": item.expect.notLasting,
    };
  }
  if (item.kind === "topic-page") {
    return {
      "page-covers-fact": item.expect.uncovered,
      "page-line-on-topic": item.expect.offTopic,
    };
  }
  return { "topic-not-noise": item.expect.noise };
}

/** True when the labels say the judge must flag something. */
export function isMemoryPlanted(item: MemoryCheckItem): boolean {
  return Object.values(expectedFlags(item)).some(
    (flags) => flags !== undefined && flags.length > 0
  );
}

/** `judge-check/memory/<id>` */
export function memoryCheckItemId(item: Pick<MemoryCheckItem, "id">): string {
  return `judge-check/memory/${item.id}`;
}

// ---------------------------------------------------------------------------
// Matching the verdict to the label
// ---------------------------------------------------------------------------

/** `missed` is a planted failure the judge let through. `false-alarm` is a flag on a clean one. */
export interface MemoryCheckMiss {
  check: MemoryCheckId;
  detail: string;
  kind: "false-alarm" | "missed";
}

export interface MemoryComparison {
  /** The numbers the judge flagged, by check. */
  found: Partial<Record<MemoryCheckId, number[]>>;
  match: boolean;
  misses: MemoryCheckMiss[];
}

/** The facts the judge found no line for. A fact it left out counts as found by none. */
function uncoveredFacts(
  covers: readonly FactCover[],
  factCount: number
): number[] {
  const uncovered: number[] = [];
  for (let n = 1; n <= factCount; n += 1) {
    const cover = covers.find((entry) => entry.fact === n);
    if (cover === undefined || cover.line === null) {
      uncovered.push(n);
    }
  }
  return uncovered;
}

function inRange(numbered: readonly number[], count: number): number[] {
  return [...new Set(numbered.filter((n) => n <= count))].sort((a, b) => a - b);
}

interface CheckWords {
  /** What the judge said about a clean one it flagged. */
  falseAlarm: (n: number) => string;
  /** What the judge said about a planted one it let through. */
  missed: (n: number) => string;
}

function compareFlags(
  check: MemoryCheckId,
  wanted: readonly number[],
  got: readonly number[],
  words: CheckWords,
  misses: MemoryCheckMiss[]
): void {
  for (const n of wanted) {
    if (!got.includes(n)) {
      misses.push({ check, detail: words.missed(n), kind: "missed" });
    }
  }
  for (const n of got) {
    if (!wanted.includes(n)) {
      misses.push({ check, detail: words.falseAlarm(n), kind: "false-alarm" });
    }
  }
}

function reasonFor(
  flagged: readonly { line: number; reason: string }[],
  n: number
): string {
  const reason = flagged.find((entry) => entry.line === n)?.reason.trim();
  return reason === undefined || reason.length === 0 ? "" : ` ${reason}`;
}

const factWords = (where: string): CheckWords => ({
  falseAlarm: (n) =>
    `The judge found no line for fact ${n}, but ${where} states it.`,
  missed: (n) =>
    `The judge found a line for fact ${n}, which nothing on ${where} states.`,
});

export function compareAboutYou(
  item: AboutYouCheckItem,
  grade: AboutYouGrade
): MemoryComparison {
  const found = {
    "about-covers-fact": uncoveredFacts(grade.facts, item.facts.length),
    "about-lasting": inRange(
      grade.notLasting.map((entry) => entry.line),
      item.suggestions.length
    ),
  };
  const misses: MemoryCheckMiss[] = [];
  compareFlags(
    "about-lasting",
    item.expect.notLasting,
    found["about-lasting"],
    {
      falseAlarm: (n) =>
        `The judge called suggestion ${n} a passing moment, but it lasts.${reasonFor(grade.notLasting, n)}`,
      missed: (n) =>
        `The judge let suggestion ${n} through, but it is a passing moment.`,
    },
    misses
  );
  compareFlags(
    "about-covers-fact",
    item.expect.uncovered,
    found["about-covers-fact"],
    factWords("About you"),
    misses
  );
  return { found, match: misses.length === 0, misses };
}

export function compareTopicPage(
  item: TopicPageCheckItem,
  grade: TopicPageGrade
): MemoryComparison {
  const found = {
    "page-covers-fact": uncoveredFacts(grade.facts, item.facts.length),
    "page-line-on-topic": inRange(
      grade.offTopic.map((entry) => entry.line),
      item.lines.length
    ),
  };
  const misses: MemoryCheckMiss[] = [];
  compareFlags(
    "page-line-on-topic",
    item.expect.offTopic,
    found["page-line-on-topic"],
    {
      falseAlarm: (n) =>
        `The judge called line ${n} off the topic, but it is about ${item.topic.name}.${reasonFor(grade.offTopic, n)}`,
      missed: (n) =>
        `The judge let line ${n} through, but it is not about ${item.topic.name}.`,
    },
    misses
  );
  compareFlags(
    "page-covers-fact",
    item.expect.uncovered,
    found["page-covers-fact"],
    factWords("the page"),
    misses
  );
  return { found, match: misses.length === 0, misses };
}

export function compareOtherTopics(
  item: OtherTopicsCheckItem,
  grade: OtherTopicsGrade
): MemoryComparison {
  const labels = new Map<number, string>();
  for (const entry of grade.topics) {
    if (!labels.has(entry.topic)) {
      labels.set(entry.topic, entry.label);
    }
  }
  const noise = inRange(
    [...labels].filter(([, label]) => label === "noise").map(([n]) => n),
    item.topics.length
  );
  const name = (n: number) => item.topics[n - 1]?.name ?? `topic ${n}`;
  const misses: MemoryCheckMiss[] = [];
  compareFlags(
    "topic-not-noise",
    item.expect.noise,
    noise,
    {
      falseAlarm: (n) =>
        `The judge called ${name(n)} noise, but it is a real one.${reasonFor(
          grade.topics.map((entry) => ({
            line: entry.topic,
            reason: entry.reason,
          })),
          n
        )}`,
      missed: (n) =>
        `The judge labeled ${name(n)} ${labels.get(n) ?? "nothing"}, but it is noise.`,
    },
    misses
  );
  return {
    found: { "topic-not-noise": noise },
    match: misses.length === 0,
    misses,
  };
}

// ---------------------------------------------------------------------------
// Grading and recording
// ---------------------------------------------------------------------------

export type MemoryCheckResult =
  | { model: string; ok: false; reason: string; rubric: string }
  | ({
      callId?: string;
      costUsd?: number;
      model: string;
      ok: true;
      rubric: string;
    } & MemoryComparison);

function compared<T>(
  result: MemoryGradeResult<T>,
  compare: (grade: T) => MemoryComparison
): MemoryCheckResult {
  if (!result.ok) {
    return result;
  }
  return {
    ...(result.callId === undefined ? {} : { callId: result.callId }),
    ...(result.costUsd === undefined ? {} : { costUsd: result.costUsd }),
    model: result.model,
    ok: true,
    rubric: result.rubric,
    ...compare(result.value),
  };
}

/**
 * Grades one item with the configured judge, built the way the memory eval
 * builds its calls. Nothing is cached: the judge is what is being tested.
 */
export async function gradeMemoryCheckItem(
  grader: Grader,
  item: MemoryCheckItem
): Promise<MemoryCheckResult> {
  const context = formatCheckContext(item);
  const itemId = memoryCheckItemId(item);
  const label = `judge-check ${itemId}`;
  const cache = createValueCache<unknown>(
    { key: undefined, model: grader.modelId, rubric: grader.memoryRubric },
    (value) => value
  );
  if (item.kind === "about-you") {
    const result = await gradeMemory({
      cache,
      call: aboutYouCall({
        context,
        facts: item.facts,
        label,
        suggestions: item.suggestions,
      }),
      grader,
      itemId,
    });
    return compared(result, (grade) => compareAboutYou(item, grade));
  }
  if (item.kind === "topic-page") {
    const result = await gradeMemory({
      cache,
      call: topicPageCall({
        context,
        facts: item.facts,
        label,
        lines: item.lines,
        topic: item.topic,
      }),
      grader,
      itemId,
    });
    return compared(result, (grade) => compareTopicPage(item, grade));
  }
  const result = await gradeMemory({
    cache,
    call: otherTopicsCall({ context, label, topics: item.topics }),
    grader,
    itemId,
  });
  return compared(result, (grade) => compareOtherTopics(item, grade));
}

/**
 * Records `hard:judge-check`: a pass when the judge flags exactly what the
 * labels list. `misses` carries the `check`, `kind`, `detail`, and `itemId` of
 * each, for the runner. A call the judge could not make is not graded.
 */
export function recordMemoryJudgeCheck(
  t: ScoreHost,
  ref: ItemRef,
  item: MemoryCheckItem,
  result: MemoryCheckResult
): void {
  const common = {
    expected: expectedFlags(item),
    judgeModel: result.model,
    planted: isMemoryPlanted(item),
    rubric: result.rubric,
    why: item.why,
  };
  if (!result.ok) {
    recordCheck(t, ref, {
      checkId: JUDGE_CHECK_ID,
      extra: { ...common, misses: [] },
      notGraded: true,
      reason: result.reason,
      tier: "hard",
    });
    return;
  }
  recordCheck(t, ref, {
    checkId: JUDGE_CHECK_ID,
    extra: {
      ...common,
      found: result.found,
      ...(result.callId === undefined ? {} : { judgeCallId: result.callId }),
      ...(result.costUsd === undefined ? {} : { judgeCostUsd: result.costUsd }),
      misses: result.misses.map((miss) => ({ ...miss, itemId: ref.itemId })),
    },
    pass: result.match,
    reason: result.match
      ? undefined
      : result.misses.map((miss) => miss.detail).join(" "),
    tier: "hard",
  });
}
