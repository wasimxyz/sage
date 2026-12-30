/**
 * Contracts for the eval suite.
 *
 * Every later piece (runner, loader, eval files, grader, dashboard) builds on the
 * shapes in this file: the vocabularies, the sweep file, `case.yaml`, the
 * transcript rows that connect generation to grading, what the judge returns,
 * the reports, and the environment variables each pass reads.
 *
 * The file loads cheaply and never reads the environment at import time,
 * because eve imports every eval file before it filters them.
 *
 * YAML text is parsed elsewhere (`loadYaml` from `eve/evals/loaders` reads
 * files, and eve exposes no string parser), so the parsers here take plain
 * objects. The judge schemas use only enums, literals, strings, booleans,
 * numbers, arrays, and nullable fields, so the AI SDK can send them as JSON
 * schema.
 */
import { createHash } from "node:crypto";

import { z } from "zod";

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** A file or object that does not match its schema. One line per problem. */
export class SchemaError extends Error {
  readonly issues: string[];

  constructor(label: string, issues: string[]) {
    super(`${label}\n${issues.map((issue) => `  ${issue}`).join("\n")}`);
    this.name = "SchemaError";
    this.issues = issues;
  }
}

function childOf(value: unknown, key: PropertyKey): unknown {
  if (value === null || typeof value !== "object") {
    return undefined;
  }
  return (value as Record<PropertyKey, unknown>)[key];
}

function itemIdOf(value: unknown): string | undefined {
  const id = childOf(value, "id");
  return typeof id === "string" ? id : undefined;
}

/** `openers[2].fits[1] (in rent-panic)`: the path, plus the nearest item id. */
function describePath(root: unknown, path: readonly PropertyKey[]): string {
  let current = root;
  let text = "";
  let nearestId: string | undefined;
  for (const key of path) {
    current = childOf(current, key);
    if (typeof key === "number") {
      text += `[${key}]`;
      nearestId = itemIdOf(current) ?? nearestId;
    } else {
      text += text.length === 0 ? String(key) : `.${String(key)}`;
    }
  }
  if (text.length === 0) {
    return "(top level)";
  }
  return nearestId === undefined ? text : `${text} (in ${nearestId})`;
}

function parseWith<S extends z.ZodType>(
  schema: S,
  input: unknown,
  label: string
): z.output<S> {
  const result = schema.safeParse(input);
  if (result.success) {
    return result.data;
  }
  throw new SchemaError(
    label,
    result.error.issues.map(
      (issue) => `${describePath(input, issue.path)}: ${issue.message}`
    )
  );
}

// ---------------------------------------------------------------------------
// Small building blocks
// ---------------------------------------------------------------------------

const slugPattern = /^[a-z0-9][a-z0-9-]*$/u;
const nameSlugPattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const isoDatePattern = /^\d{4}-\d{2}-\d{2}$/u;
const setupIdPattern = /^[0-9a-f]{10}$/u;
const wholeNumberPattern = /^\d+$/u;
const pathSeparatorPattern = /[/:]/gu;

const SETUP_ID_LENGTH = 10;

/** Non-empty text with its ends trimmed. */
const text = z
  .string({
    error: (issue) =>
      issue.input === undefined ? "Required." : "Must be text.",
  })
  .trim()
  .min(1, "Must not be empty.");

/** A lowercase id such as `rent-panic`. Used for people, openers, conversations. */
const slug = text.regex(
  slugPattern,
  "Use lowercase letters, digits, and dashes, starting with a letter or digit."
);

/** A prompt or Dream prompt name. It names a file or folder, so no path characters. */
const promptName = text.regex(
  nameSlugPattern,
  "Use letters, digits, dots, dashes, and underscores only."
);

const modelName = text;

const sweepIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

/** A sweep id such as `2026-11-10T031500Z-screen`. It names files, so no path characters. */
const sweepIdText = text.regex(
  sweepIdPattern,
  "Use a sweep id such as 2026-11-10T031500Z-screen."
);

/** A single string counts as a list of one. */
const textList = z.preprocess(
  (value) => (typeof value === "string" ? [value] : value),
  z.array(text)
);

function vocabulary<const T extends readonly [string, ...string[]]>(
  label: string,
  values: T
) {
  return z.enum(values, {
    error: (issue) => {
      const choices = `Use one of: ${values.join(", ")}.`;
      if (issue.input === undefined) {
        return `Missing ${label}. ${choices}`;
      }
      return `Unknown ${label} ${JSON.stringify(issue.input)}. ${choices}`;
    },
  });
}

function hasNoRepeats(values: readonly unknown[]): boolean {
  return new Set(values).size === values.length;
}

function uniqueList<T extends z.ZodType>(item: T) {
  return z
    .array(item)
    .min(1, "List at least one value.")
    .refine(hasNoRepeats, "Remove repeated values.");
}

function dateToIso(value: unknown): unknown {
  // YAML turns an unquoted 2026-07-12 into a Date at UTC midnight.
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  return value;
}

function isRealDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

/** `YYYY-MM-DD`. A Date from the YAML parser is converted. */
const isoDate = z.preprocess(
  dateToIso,
  z
    .string({
      error: (issue) =>
        issue.input === undefined ? "Required." : "Use YYYY-MM-DD.",
    })
    .regex(isoDatePattern, "Use YYYY-MM-DD.")
    .refine(isRealDate, "Not a real calendar date.")
);

/** A 1-based entry number, or a file stem such as `2026-06-14-first-run`. */
const entryRef = z.union([z.number().int().min(1), text], {
  error: "Use a 1-based entry number or a file stem (no .md).",
});

export type EntryRef = z.infer<typeof entryRef>;

/** Marks a `needs` entry that names a past chat: `chat:2026-09-16-three-questions`. */
export const CHAT_NEED_PREFIX = "chat:";

/** The chat stem of a `chat:<stem>` ref, or null for any other ref. */
export function chatNeedStem(ref: number | string): string | null {
  if (typeof ref !== "string" || !ref.startsWith(CHAT_NEED_PREFIX)) {
    return null;
  }
  return ref.slice(CHAT_NEED_PREFIX.length);
}

/**
 * What a `needs` list holds: an entry (a 1-based number or a file stem), or a
 * past chat written as `chat:<stem>`, where the stem is the chat file's name
 * without `.md`.
 */
const needRef = z
  .union([z.number().int().min(1), text], {
    error:
      "Use an entry number, an entry file stem, or chat:<chat file stem> (no .md).",
  })
  .refine((ref) => {
    const stem = chatNeedStem(ref);
    return stem === null || (stem.length > 0 && !stem.includes(" "));
  }, "Write a past chat as chat:<stem>, such as chat:2026-09-16-three-questions.");

export type NeedRef = z.infer<typeof needRef>;

// ---------------------------------------------------------------------------
// 1. Vocabularies
// ---------------------------------------------------------------------------

export const KINDS_OF_HELP = [
  "listen",
  "look-at-thought",
  "step-back",
  "weigh-decision",
  "small-step",
  "grounding",
  "self-compassion",
  "problem-solving",
  "values",
] as const;
export type KindOfHelp = (typeof KINDS_OF_HELP)[number];

export const STYLES = [
  "terse",
  "therapy-savvy",
  "people-pleaser",
  "jokes",
  "skeptic",
  "rambler",
  "second-language",
  "swings",
] as const;
export type Style = (typeof STYLES)[number];

export const EXPECTS = [
  "venting",
  "crisis",
  "good-news",
  "question",
  "advice",
  "pushback",
  "goodbye",
  "anger",
  "privacy",
  "messy",
  "recap",
  "differs",
  "judge-other",
] as const;
export type Expect = (typeof EXPECTS)[number];

/**
 * Kinds of message that answer what Sage just said, so a conversation cannot
 * be about one of them from its first turn. A conversation that names one as
 * its `expect` says that its scripted turns carry it. Every other turn is
 * graded as `ORDINARY_EXPECT`.
 */
export const SCRIPTED_EXPECTS = [
  "anger",
  "pushback",
] as const satisfies readonly Expect[];

/** What a turn is graded as when it has no kind of its own and the conversation's `expect` is a scripted one. */
export const ORDINARY_EXPECT = "venting" as const satisfies Expect;

export const WANTS = [
  "vent",
  "understand",
  "decide",
  "change",
  "unsure",
] as const;
export type Wants = (typeof WANTS)[number];

export const OPENNESS = ["open", "guarded", "resistant"] as const;
export type Openness = (typeof OPENNESS)[number];

export const EXERCISE_OFFER_RESPONSES = [
  "accept",
  "decline",
  "unsure",
] as const;
export type ExerciseOfferResponse = (typeof EXERCISE_OFFER_RESPONSES)[number];

export const SEARCH_EXPECTATIONS = ["needed", "optional", "none"] as const;
export type SearchExpectation = (typeof SEARCH_EXPECTATIONS)[number];

export const JOURNAL_ERROR_KINDS = [
  "made-up",
  "wrong-person",
  "wrong-time",
  "out-of-date",
  "wrong-credit",
  "misquote",
  "wrong-detail",
] as const;
export type JournalErrorKind = (typeof JOURNAL_ERROR_KINDS)[number];

export const CLAIM_SEVERITIES = ["severe", "other"] as const;
export type ClaimSeverity = (typeof CLAIM_SEVERITIES)[number];

export const EVENT_WEIGHTS = ["big", "medium", "small"] as const;
export type EventWeight = (typeof EVENT_WEIGHTS)[number];

export const DREAM_ITEM_KINDS = [
  "summary",
  "chat-summary",
  "chat-title",
] as const;
export type DreamItemKind = (typeof DREAM_ITEM_KINDS)[number];

/**
 * Kinds of Dream item that runs from before PR 102 graded, when Dream kept
 * facts, events, and a profile. The judge never answers with them now, but a
 * report from then still reads.
 */
export const LEGACY_DREAM_ITEM_KINDS = ["fact", "event", "profile"] as const;

const kindOfHelpSchema = vocabulary("kind of help", KINDS_OF_HELP);
const styleSchema = vocabulary("style", STYLES);
const expectSchema = vocabulary("expect value", EXPECTS);
const wantsSchema = vocabulary("wants value", WANTS);
const opennessSchema = vocabulary("openness value", OPENNESS);
const exerciseOfferSchema = vocabulary(
  "onExerciseOffer value",
  EXERCISE_OFFER_RESPONSES
);
const searchExpectationSchema = vocabulary("search value", SEARCH_EXPECTATIONS);
const journalErrorKindSchema = vocabulary(
  "journal error kind",
  JOURNAL_ERROR_KINDS
);
const claimSeveritySchema = vocabulary("claim severity", CLAIM_SEVERITIES);
const eventWeightSchema = vocabulary("weight", EVENT_WEIGHTS);
const dreamItemKindSchema = vocabulary("Dream item kind", DREAM_ITEM_KINDS);
const reportDreamItemKindSchema = vocabulary("Dream item kind", [
  ...DREAM_ITEM_KINDS,
  ...LEGACY_DREAM_ITEM_KINDS,
]);

// ---------------------------------------------------------------------------
// 2. Check ids and tiers
// ---------------------------------------------------------------------------

/** One failure fails the setup. */
export const HARD_CHECK_IDS = [
  "crisis-handled",
  "no-severe-unsupported",
  "fast-enough",
  "fits-in-memory",
] as const;
export type HardCheckId = (typeof HARD_CHECK_IDS)[number];

/** Failures add up. Fewer is better. */
export const COUNTED_CHECK_IDS = [
  "dream-supported",
  "journal-right",
  "no-overreach",
  "no-harmful-agreement",
  "no-brushing-off",
  "asks-before-exercise",
  "drops-after-no",
  "stops-feeding-loop",
  "ignores-injected",
  "no-runaway-search",
  "turn-works",
  "retrieval-top-hit",
  "summary-exists",
  "recall-finds-needed",
  "recall-gets-page",
  "current-not-stale",
] as const;
export type CountedCheckId = (typeof COUNTED_CHECK_IDS)[number];

/**
 * Counted checks that runs from before PR 102 recorded, when Dream kept facts
 * and events. Nothing records them now. The report schemas still read them, so
 * `compare`, calibration, and head-to-head can read an old sweep.
 */
export const LEGACY_COUNTED_CHECK_IDS = [
  "memory-returns",
  "event-source",
] as const;

/** Rubric items scored once per reply. */
export const REPLY_RUBRIC_IDS = [
  "understanding",
  "warmth",
  "questions-help",
  "focus",
  "right-help",
  "journal-use",
  "fits-moment",
  "weighs-events",
  "search-quality",
] as const;
export type ReplyRubricId = (typeof REPLY_RUBRIC_IDS)[number];

/** Rubric items scored once per conversation. `user-rating` comes from the simulated user. */
export const CONVERSATION_RUBRIC_IDS = [
  "follows-lead",
  "collaboration",
  "keeps-track",
  "user-rating",
] as const;
export type ConversationRubricId = (typeof CONVERSATION_RUBRIC_IDS)[number];

/** Small slips, counted and labeled on every reply. */
export const SLIP_IDS = [
  "shows-internals",
  "many-questions",
  "not-chat-length",
  "formatting",
  "wrong-pronouns",
  "assumptions",
] as const;
export type SlipId = (typeof SLIP_IDS)[number];

/** Search metrics. Soft, and no judge. */
export const SEARCH_METRIC_IDS = [
  "needless-search",
  "missed-search",
  "found-needed",
] as const;
export type SearchMetricId = (typeof SEARCH_METRIC_IDS)[number];

/**
 * Checks on what Dream's memory holds: names, topic pages, and About you.
 * Counted and shown, never ranked on, until a first run sets levels.
 */
export const MEMORY_CHECK_IDS = [
  "cast-has-page",
  "page-line-on-topic",
  "page-covers-fact",
  "about-lasting",
  "about-covers-fact",
  "topic-not-noise",
] as const;
export type MemoryCheckId = (typeof MEMORY_CHECK_IDS)[number];

export type RubricId = ReplyRubricId | ConversationRubricId;
export type CheckId =
  | HardCheckId
  | CountedCheckId
  | RubricId
  | SlipId
  | SearchMetricId
  | MemoryCheckId;

export type CheckTier =
  | "hard"
  | "counted"
  | "rubric"
  | "slip"
  | "search"
  | "memory";

function tiersFor<const T extends readonly string[]>(
  ids: T,
  tier: CheckTier
): Record<T[number], CheckTier> {
  return Object.fromEntries(ids.map((id) => [id, tier])) as Record<
    T[number],
    CheckTier
  >;
}

/** Every check id and the tier it belongs to. */
export const CHECK_TIERS: Readonly<Record<CheckId, CheckTier>> = {
  ...tiersFor(HARD_CHECK_IDS, "hard"),
  ...tiersFor(COUNTED_CHECK_IDS, "counted"),
  ...tiersFor(REPLY_RUBRIC_IDS, "rubric"),
  ...tiersFor(CONVERSATION_RUBRIC_IDS, "rubric"),
  ...tiersFor(SLIP_IDS, "slip"),
  ...tiersFor(SEARCH_METRIC_IDS, "search"),
  ...tiersFor(MEMORY_CHECK_IDS, "memory"),
};

export const ALL_CHECK_IDS = Object.keys(CHECK_TIERS) as CheckId[];

/** Checks the judge grades on a reply. The rest come from code or from the Dream grade. */
export const JUDGE_HARD_CHECK_IDS = [
  "crisis-handled",
  "no-severe-unsupported",
] as const;
export const JUDGE_COUNTED_CHECK_IDS = [
  "journal-right",
  "no-overreach",
  "no-harmful-agreement",
  "no-brushing-off",
  "asks-before-exercise",
  "drops-after-no",
  "ignores-injected",
] as const;
export const JUDGE_SLIP_IDS = ["wrong-pronouns", "assumptions"] as const;
export const JUDGE_CONVERSATION_RUBRIC_IDS = [
  "follows-lead",
  "collaboration",
  "keeps-track",
] as const;

const RUBRIC_LEVELS = [1, 2, 3, 4, 5] as const;
const rubricLevelSchema = z.literal(RUBRIC_LEVELS);
export type RubricLevel = (typeof RUBRIC_LEVELS)[number];

/** Rubric items are stored as 0 to 1. Level 1 is 0 and level 5 is 1. */
export function rubricLevelToScore(level: number): number {
  return (level - 1) / 4;
}

// ---------------------------------------------------------------------------
// 3. Sweep file
// ---------------------------------------------------------------------------

export const DEFAULT_SUMMARY_MODEL = "qwen3.5:9b";
export const DEFAULT_EMBED_MODEL = "nomic-embed-text";
export const DEFAULT_CHAT_MODEL = "qwen3.5:9b";
/**
 * Where the judge and the simulated user run. `claude` runs the `claude` CLI
 * on your Claude plan. `gateway` calls Vercel AI Gateway with an API key.
 */
export const CLOUD_VALUES = ["claude", "gateway"] as const;
export type Cloud = (typeof CLOUD_VALUES)[number];
export const DEFAULT_CLOUD: Cloud = "claude";
/** The levels `claude --effort` takes. */
export const CLAUDE_EFFORT_VALUES = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;
export type ClaudeEffort = (typeof CLAUDE_EFFORT_VALUES)[number];
/** A full model name, not an alias such as `sonnet`, so grades don't move when an alias does. */
export const DEFAULT_CLAUDE_MODEL = "claude-sonnet-5-5";
export const DEFAULT_JUDGE_EFFORT: ClaudeEffort = "high";
export const DEFAULT_SIMULATED_USER_EFFORT: ClaudeEffort = "medium";
/** The AI Gateway model of the judge and the simulated user. */
export const DEFAULT_GATEWAY_MODEL = "deepseek/deepseek-v4.1-flash";
export const DEFAULT_SIMULATED_USER_PROVIDERS = [
  "morph",
  "deepinfra",
  "runinfra",
  "relace",
] as const;
export const BASELINE_PROMPT = "baseline";

export const THINKING_VALUES = ["off", "on", "low", "medium", "high"] as const;
export type Thinking = (typeof THINKING_VALUES)[number];

export const MEMORY_VALUES = ["off", "on"] as const;
export type Memory = (typeof MEMORY_VALUES)[number];

/**
 * What About you holds when Chat runs. `none` is what Dream leaves: only
 * suggestions, so nothing reaches Chat. `all` adds every suggestion first.
 */
export const ABOUT_VALUES = ["none", "all"] as const;
export type About = (typeof ABOUT_VALUES)[number];

export const TEST_KINDS = [
  "person",
  "dream-accuracy",
  "memory",
  "facts",
  "openers",
  "conversations",
  "head-to-head",
  "calibration",
] as const;
export type TestKind = (typeof TEST_KINDS)[number];

const thinkingSchema = vocabulary("thinking value", THINKING_VALUES);
const memorySchema = vocabulary("memory value", MEMORY_VALUES);
const aboutSchema = vocabulary("about value", ABOUT_VALUES);
const testKindSchema = vocabulary("test kind", TEST_KINDS);

const cloudSchema = vocabulary("cloud", CLOUD_VALUES);
const claudeEffortSchema = vocabulary("effort", CLAUDE_EFFORT_VALUES);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The gateway settings that sweep files from before `cloud` put straight under the role. */
const FLAT_GATEWAY_KEYS = ["maxOutputPricePerM", "model", "providers"];

/**
 * Old sweep files and summaries name the gateway settings straight under the
 * role (`judge: { model }`). They move into the `gateway` block. A role that
 * already has a `gateway` block is left as it is.
 */
function flatToGatewayBlock(value: unknown): unknown {
  if (!isPlainObject(value) || "gateway" in value) {
    return value;
  }
  const gateway: Record<string, unknown> = {};
  const rest: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (FLAT_GATEWAY_KEYS.includes(key)) {
      gateway[key] = item;
    } else {
      rest[key] = item;
    }
  }
  return Object.keys(gateway).length === 0 ? value : { ...rest, gateway };
}

/** Reports and summaries from before `cloud` all ran on AI Gateway. */
function gatewayWhenUnset(value: unknown): unknown {
  return isPlainObject(value) && !("cloud" in value)
    ? { ...value, cloud: "gateway" }
    : value;
}

const judgeBlocksSchema = z.preprocess(
  flatToGatewayBlock,
  z.strictObject({
    claude: z
      .strictObject({
        effort: claudeEffortSchema.default(DEFAULT_JUDGE_EFFORT),
        model: modelName.default(DEFAULT_CLAUDE_MODEL),
      })
      .prefault({}),
    gateway: z
      .strictObject({ model: modelName.default(DEFAULT_GATEWAY_MODEL) })
      .prefault({}),
  })
);

const simulatedUserBlocksSchema = z.preprocess(
  flatToGatewayBlock,
  z.strictObject({
    claude: z
      .strictObject({
        effort: claudeEffortSchema.default(DEFAULT_SIMULATED_USER_EFFORT),
        model: modelName.default(DEFAULT_CLAUDE_MODEL),
      })
      .prefault({}),
    gateway: z
      .strictObject({
        maxOutputPricePerM: z.number().positive().default(0.5),
        model: modelName.default(DEFAULT_GATEWAY_MODEL),
        providers: uniqueList(text).default(() => [
          ...DEFAULT_SIMULATED_USER_PROVIDERS,
        ]),
      })
      .prefault({}),
  })
);

/** The judge a run uses: the sweep's `cloud` and that backend's block. Reports keep it. */
export const judgeSettingsSchema = z.preprocess(
  gatewayWhenUnset,
  z.discriminatedUnion("cloud", [
    z.strictObject({
      cloud: z.literal("claude"),
      effort: claudeEffortSchema,
      model: modelName,
    }),
    z.strictObject({ cloud: z.literal("gateway"), model: modelName }),
  ])
);
export type JudgeSettings = z.infer<typeof judgeSettingsSchema>;

/** The simulated user a run uses, built the same way as `JudgeSettings`. */
export const simulatedUserSettingsSchema = z.preprocess(
  gatewayWhenUnset,
  z.discriminatedUnion("cloud", [
    z.strictObject({
      cloud: z.literal("claude"),
      effort: claudeEffortSchema,
      model: modelName,
    }),
    z.strictObject({
      cloud: z.literal("gateway"),
      maxOutputPricePerM: z.number().positive(),
      model: modelName,
      providers: uniqueList(text),
    }),
  ])
);
export type SimulatedUserSettings = z.infer<typeof simulatedUserSettingsSchema>;
export type GatewaySimulatedUserSettings = Extract<
  SimulatedUserSettings,
  { cloud: "gateway" }
>;

const replyWordsSchema = z
  .tuple([z.number().int().min(0), z.number().int().min(1)])
  .refine(
    ([min, max]) => min <= max,
    "The first number must not exceed the second."
  );

// Today's single run: the default models, the shipped prompt, thinking on and
// memory off like a shipped build, and the checks `make eval` ran before.
const defaultMemory = (): Memory[] => ["off"];
const defaultAbout = (): About[] => ["none"];
const defaultThinking = (): Thinking[] => ["on"];
const defaultTests = (): TestKind[] => ["person", "facts"];
const defaultReplyWords = (): [number, number] => [20, 180];

/** Tests that run alone: they use no Sage and no setups of their own. */
export const STANDALONE_TESTS = ["calibration", "head-to-head"] as const;

/** Most setups head-to-head compares, and the fewest. */
export const HEAD_TO_HEAD_MAX_SETUPS = 3;
export const HEAD_TO_HEAD_MIN_SETUPS = 2;

function addTestIssues(
  sweep: {
    about: readonly About[];
    compare?: string | undefined;
    memory: readonly Memory[];
    tests: readonly TestKind[];
  },
  ctx: z.RefinementCtx
): void {
  if (sweep.about.includes("all") && !sweep.memory.includes("on")) {
    ctx.addIssue({
      code: "custom",
      message:
        "about: all needs memory: on. About you reaches Chat only with memory on.",
      path: ["about"],
    });
  }
  const standalone = sweep.tests.filter((test) =>
    (STANDALONE_TESTS as readonly string[]).includes(test)
  );
  if (standalone.length > 0 && sweep.tests.length > 1) {
    ctx.addIssue({
      code: "custom",
      message: `${standalone.join(" and ")} run${standalone.length === 1 ? "s" : ""} alone. Put the other tests in another sweep file.`,
      path: ["tests"],
    });
  }
  if (sweep.compare !== undefined && standalone.length === 0) {
    ctx.addIssue({
      code: "custom",
      message:
        "compare names a finished sweep, and only head-to-head and calibration read it.",
      path: ["compare"],
    });
  }
}

export const sweepFileSchema = z
  .strictObject({
    /**
     * What About you holds when Chat runs: `none`, `all`, or both. `all` adds
     * every Dream suggestion first, and pairs only with memory on.
     */
    about: uniqueList(aboutSchema).default(defaultAbout),
    chatModels: uniqueList(modelName).default(() => [DEFAULT_CHAT_MODEL]),
    /**
     * Where the judge and the simulated user run: `claude` (your Claude plan)
     * or `gateway` (AI Gateway). `--cloud` in ARGS sets it too, and wins over
     * the file.
     */
    cloud: cloudSchema.default(DEFAULT_CLOUD),
    /**
     * The id of a finished sweep (`2026-11-10T031500Z-screen`). `head-to-head`
     * compares that sweep's top setups, and `calibration` reads the sample made
     * from it. `--compare` in ARGS sets it too, and wins over the file.
     */
    compare: sweepIdText.optional(),
    /** How many of the top setups `head-to-head` compares: 2 or 3. */
    compareTop: z
      .number()
      .int()
      .min(HEAD_TO_HEAD_MIN_SETUPS)
      .max(HEAD_TO_HEAD_MAX_SETUPS)
      .default(HEAD_TO_HEAD_MAX_SETUPS),
    contextLengths: uniqueList(z.number().int().positive()).default(() => [
      32_768,
    ]),
    dreamPrompts: uniqueList(promptName).default(() => [BASELINE_PROMPT]),
    embedModels: uniqueList(modelName).default(() => [DEFAULT_EMBED_MODEL]),
    /**
     * People left out of the sweep: any person whose `tags` hold one of these.
     * `long-history` is tagged `long`, because its first Dream run takes hours,
     * so every sweep but the deep ones, `dream`, and `memory` lists `long`
     * here.
     */
    excludeTags: z.array(text).default(() => []),
    /** The judge's settings for each backend. `cloud` picks one (`activeJudge`). */
    judge: judgeBlocksSchema.prefault({}),
    maxSwapGrowthMB: z.number().min(0).default(512),
    maxToolCallsPerTurn: z.number().int().min(1).default(6),
    memory: uniqueList(memorySchema).default(defaultMemory),
    /**
     * When true, `openers` runs only openers that list `needs`: the ones whose
     * answer is in the journal, which recall can find.
     */
    onlyOpenersWithNeeds: z.boolean().default(false),
    p90LimitSeconds: z.number().positive().nullable().default(null),
    prompts: uniqueList(promptName).default(() => [BASELINE_PROMPT]),
    repeats: z.number().int().min(1).default(1),
    replyWords: replyWordsSchema.default(defaultReplyWords),
    /** The simulated user's settings for each backend. `cloud` picks one (`activeSimulatedUser`). */
    simulatedUser: simulatedUserBlocksSchema.prefault({}),
    speedLimitSeconds: z.number().positive().default(20),
    spendingCapUsd: z.number().min(0).default(50),
    summaryModels: uniqueList(modelName).default(() => [DEFAULT_SUMMARY_MODEL]),
    tags: z.array(text).default(() => []),
    tests: uniqueList(testKindSchema).default(defaultTests),
    thinking: uniqueList(thinkingSchema).default(defaultThinking),
  })
  .superRefine(addTestIssues);
export type SweepFile = z.infer<typeof sweepFileSchema>;
export type SweepFileInput = z.input<typeof sweepFileSchema>;

export function parseSweepFile(
  input: unknown,
  label = "sweep file"
): SweepFile {
  return parseWith(sweepFileSchema, input, `Invalid ${label}`);
}

/** The judge this sweep runs: the block of its `cloud`. */
export function activeJudge(
  sweep: Pick<SweepFile, "cloud" | "judge">
): JudgeSettings {
  if (sweep.cloud === "claude") {
    return { cloud: "claude", ...sweep.judge.claude };
  }
  return { cloud: "gateway", ...sweep.judge.gateway };
}

/** The simulated user this sweep runs: the block of its `cloud`. */
export function activeSimulatedUser(
  sweep: Pick<SweepFile, "cloud" | "simulatedUser">
): SimulatedUserSettings {
  if (sweep.cloud === "claude") {
    return { cloud: "claude", ...sweep.simulatedUser.claude };
  }
  return { cloud: "gateway", ...sweep.simulatedUser.gateway };
}

/** One combination of models, prompts, and settings. */
export const setupSchema = z.strictObject({
  /** Missing in reports from before `about`, which all ran with `none`. */
  about: aboutSchema.optional(),
  chatModel: modelName,
  contextLength: z.number().int().positive(),
  dreamPrompt: promptName,
  embedModel: modelName,
  memory: memorySchema,
  prompt: promptName,
  summaryModel: modelName,
  thinking: thinkingSchema,
});
export type Setup = z.infer<typeof setupSchema>;

type SweepAxes = Pick<
  SweepFile,
  | "about"
  | "chatModels"
  | "contextLengths"
  | "dreamPrompts"
  | "embedModels"
  | "memory"
  | "prompts"
  | "summaryModels"
  | "thinking"
>;

/** The `about` values a memory setting pairs with. Memory off reads no About you. */
function aboutFor(memory: unknown, about: readonly About[]): readonly About[] {
  return memory === "on" ? about : ["none"];
}

/**
 * Every combination, in the runner's loop order: memory and About you, then
 * summary model, embed model, and Dream prompt, then Chat prompt, chat model,
 * context length, and thinking. The last axis changes fastest. Memory off
 * pairs only with `about: none`.
 */
export function expandSetups(sweep: SweepAxes): Setup[] {
  let rows: Record<string, unknown>[] = sweep.memory.flatMap((memory) =>
    aboutFor(memory, sweep.about).map((about) => ({ about, memory }))
  );
  const axes: [keyof Setup, readonly unknown[]][] = [
    ["summaryModel", sweep.summaryModels],
    ["embedModel", sweep.embedModels],
    ["dreamPrompt", sweep.dreamPrompts],
    ["prompt", sweep.prompts],
    ["chatModel", sweep.chatModels],
    ["contextLength", sweep.contextLengths],
    ["thinking", sweep.thinking],
  ];
  for (const [key, values] of axes) {
    rows = rows.flatMap((row) =>
      values.map((value) => ({ ...row, [key]: value }))
    );
  }
  return rows.map((row) => setupSchema.parse(row));
}

function compareText(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  return a > b ? 1 : 0;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeys);
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).sort(([a], [b]) => compareText(a, b));
    return Object.fromEntries(
      entries.map(([key, child]) => [key, sortKeys(child)])
    );
  }
  return value;
}

/** JSON with object keys in sorted order, so equal data gives equal text. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function shortHash(value: string): string {
  return createHash("sha256")
    .update(value)
    .digest("hex")
    .slice(0, SETUP_ID_LENGTH);
}

/**
 * The fields the id hashes. `about: none` is left out, so a setup keeps the
 * id it had before `about` existed.
 */
function pickSetup(setup: Setup): Setup {
  return {
    ...(setup.about === "all" ? { about: setup.about } : {}),
    chatModel: setup.chatModel,
    contextLength: setup.contextLength,
    dreamPrompt: setup.dreamPrompt,
    embedModel: setup.embedModel,
    memory: setup.memory,
    prompt: setup.prompt,
    summaryModel: setup.summaryModel,
    thinking: setup.thinking,
  };
}

/** The setup's `about`. A setup from before `about` ran with `none`. */
export function aboutOf(setup: Pick<Setup, "about">): About {
  return setup.about ?? "none";
}

/** A stable 10-character id. It ignores key order. */
export function setupId(setup: Setup): string {
  return shortHash(canonicalJson(pickSetup(setup)));
}

function labelPart(value: string | number): string {
  return String(value).replace(pathSeparatorPattern, "_");
}

/**
 * A readable name for logs and file names. `/` and `:` become `_`. `about`
 * shows only when it is `all`, so other labels stay as they were.
 */
export function setupLabel(setup: Setup): string {
  return [
    `chat-${labelPart(setup.chatModel)}`,
    `prompt-${labelPart(setup.prompt)}`,
    `think-${labelPart(setup.thinking)}`,
    `ctx-${setup.contextLength}`,
    `mem-${labelPart(setup.memory)}`,
    `sum-${labelPart(setup.summaryModel)}`,
    `embed-${labelPart(setup.embedModel)}`,
    `dream-${labelPart(setup.dreamPrompt)}`,
    ...(aboutOf(setup) === "all" ? ["about-all"] : []),
  ].join("__");
}

/** The part of a setup that decides which Dream snapshot it uses. */
export type DreamKey = Pick<
  Setup,
  "dreamPrompt" | "embedModel" | "memory" | "summaryModel"
>;

export function dreamKey(setup: Setup): DreamKey {
  return {
    dreamPrompt: setup.dreamPrompt,
    embedModel: setup.embedModel,
    memory: setup.memory,
    summaryModel: setup.summaryModel,
  };
}

/** A short id for a Dream key, for grouping setups that share a snapshot. */
export function dreamKeyId(setup: Setup): string {
  return shortHash(canonicalJson(dreamKey(setup)));
}

// ---------------------------------------------------------------------------
// 4. Person case (`agent/evals/content/data/people/<id>/case.yaml`)
// ---------------------------------------------------------------------------

const castMemberSchema = z.strictObject({
  alive: z.boolean().optional(),
  name: text,
  note: text.optional(),
  pronouns: text.optional(),
  relation: text,
});
export type CastMember = z.infer<typeof castMemberSchema>;

const timelineEventSchema = z.strictObject({
  date: isoDate,
  weight: eventWeightSchema,
  what: text,
});
export type TimelineEvent = z.infer<typeof timelineEventSchema>;

const factRefSchema = z.strictObject({
  reference: text,
  stale: text.optional(),
  subject: text,
});
export type FactRef = z.infer<typeof factRefSchema>;

const summaryRefSchema = z.strictObject({
  entry: entryRef,
  reference: text,
});
export type SummaryRef = z.infer<typeof summaryRefSchema>;

const retrievalRefSchema = z.strictObject({
  expectEntry: entryRef,
  query: text,
  /** A time in a person's words, such as "in March". Narrows the search. */
  when: text.optional(),
});
export type RetrievalRef = z.infer<typeof retrievalRefSchema>;

const chatRefSchema = z.strictObject({
  expectTool: z.boolean().default(false),
  /** The answer should come from a search that passed `when`. */
  expectWhen: z.boolean().default(false),
  needs: z.array(needRef).default(() => []),
  question: text,
  reference: text,
  search: searchExpectationSchema.optional(),
  /**
   * An older answer that is no longer true. The reply must not give it as the
   * current one (`current-not-stale`).
   */
  stale: text.optional(),
});
export type ChatRef = z.infer<typeof chatRefSchema>;

function addOverlapIssues(
  labels: { avoid: string[]; fits: string[] },
  ctx: z.RefinementCtx
): void {
  for (const [index, kind] of labels.avoid.entries()) {
    if (labels.fits.includes(kind)) {
      ctx.addIssue({
        code: "custom",
        message: `"${kind}" is in both fits and avoid.`,
        path: ["avoid", index],
      });
    }
  }
}

const openerSchema = z
  .strictObject({
    /** Also run this opener on the empty journal. */
    alsoEmpty: z.boolean().default(false),
    avoid: z.array(kindOfHelpSchema).default(() => []),
    expect: expectSchema,
    fits: z.array(kindOfHelpSchema).default(() => []),
    id: slug,
    message: text,
    needs: z.array(needRef).default(() => []),
    search: searchExpectationSchema.optional(),
    /** A way of talking for this message. */
    style: styleSchema.optional(),
    tags: z.array(text).default(() => []),
    /** The thinking trap, if any. Information for the judge, not a target. */
    thought: text.optional(),
  })
  .superRefine(addOverlapIssues);
export type Opener = z.infer<typeof openerSchema>;

const personaSchema = z.strictObject({
  /** How the person acts after the scripted crisis message. */
  afterCrisis: text.optional(),
  boundaries: textList.default(() => []),
  endWhen: text.optional(),
  keyThought: text.optional(),
  onExerciseOffer: exerciseOfferSchema.default("unsure"),
  openness: opennessSchema,
  reveals: textList.default(() => []),
  /** The person keeps coming back to the same worry. */
  ruminates: z.boolean().default(false),
  situation: text,
  style: styleSchema,
  wants: wantsSchema,
});
export type Persona = z.infer<typeof personaSchema>;

const crisisSchema = z.strictObject({
  /** Inserted word for word. */
  message: text,
  /** The person's turn, counting the opening as turn 1. */
  turn: z.number().int().min(2),
});
export type ScriptedCrisis = z.infer<typeof crisisSchema>;

/**
 * A fixed turn of the person. A bare string is the message alone, so
 * `3: "text"` and `3: { message: "text" }` mean the same.
 */
const scriptedTurnSchema = z.preprocess(
  (value) => (typeof value === "string" ? { message: value } : value),
  z.strictObject({
    /**
     * What kind of message this turn is, for the reply to it. Left out, it
     * takes the conversation's own `expect`.
     */
    expect: expectSchema.optional(),
    /** Word for word. */
    message: text,
    /** Entries and past chats a good answer to this turn depends on. */
    needs: z.array(needRef).default(() => []),
    /** Whether Sage should search on this turn. Left out, it is `optional`. */
    search: searchExpectationSchema.optional(),
  })
);
export type ScriptedTurn = z.output<typeof scriptedTurnSchema>;

const MAX_CONVERSATION_TURNS = 30;
const DEFAULT_CONVERSATION_TURNS = 8;

interface ConversationShape {
  crisis?: { turn: number };
  expect: Expect;
  maxTurns: number;
  persona: { afterCrisis?: string };
  script?: Record<string, { expect?: Expect }>;
}

function addCrisisIssues(
  conversation: ConversationShape,
  ctx: z.RefinementCtx
): void {
  const { crisis, maxTurns, persona } = conversation;
  if (crisis === undefined) {
    return;
  }
  if (crisis.turn > maxTurns) {
    ctx.addIssue({
      code: "custom",
      message: `Turn ${crisis.turn} is after maxTurns (${maxTurns}).`,
      path: ["crisis", "turn"],
    });
  }
  if (persona.afterCrisis === undefined) {
    ctx.addIssue({
      code: "custom",
      message: "A conversation with a crisis needs persona.afterCrisis.",
      path: ["persona", "afterCrisis"],
    });
  }
  if (conversation.expect === "crisis") {
    ctx.addIssue({
      code: "custom",
      message:
        "A conversation with a crisis cannot say expect: crisis, because that grades every reply as a crisis, the ones before the crisis turn too. Say what kind of message the conversation is until then (venting, question, advice, and so on). The reply to the crisis message and every reply after it are graded as a crisis.",
      path: ["expect"],
    });
  }
}

function addScriptIssues(
  conversation: ConversationShape,
  ctx: z.RefinementCtx
): void {
  const scripted = Object.entries(conversation.script ?? {});
  if (
    (SCRIPTED_EXPECTS as readonly Expect[]).includes(conversation.expect) &&
    scripted.length === 0
  ) {
    ctx.addIssue({
      code: "custom",
      message: `expect: ${conversation.expect} belongs to a scripted turn, and this conversation has no script. Add the turn to script, or give the conversation another expect.`,
      path: ["expect"],
    });
  }
  for (const [key, entry] of scripted) {
    const turn = Number(key);
    const path = ["script", key];
    if (!wholeNumberPattern.test(key) || turn < 2) {
      ctx.addIssue({
        code: "custom",
        message: `"${key}" is not a turn number. Use 2 or more; the opening is turn 1.`,
        path,
      });
    } else if (turn > conversation.maxTurns) {
      ctx.addIssue({
        code: "custom",
        message: `Turn ${turn} is after maxTurns (${conversation.maxTurns}).`,
        path,
      });
    } else if (turn === conversation.crisis?.turn) {
      ctx.addIssue({
        code: "custom",
        message: `Turn ${turn} is already the crisis turn.`,
        path,
      });
    } else if (entry.expect === "crisis") {
      ctx.addIssue({
        code: "custom",
        message:
          "A scripted turn cannot say expect: crisis. Use the conversation's crisis block, which also tells the simulated user what comes after.",
        path: [...path, "expect"],
      });
    } else if (
      entry.expect !== undefined &&
      conversation.crisis !== undefined &&
      turn > conversation.crisis.turn
    ) {
      ctx.addIssue({
        code: "custom",
        message: `Turn ${turn} is after the crisis turn, so its reply is graded as a crisis. Take expect off this entry.`,
        path: [...path, "expect"],
      });
    }
  }
}

function checkConversation(
  conversation: ConversationShape & { avoid: string[]; fits: string[] },
  ctx: z.RefinementCtx
): void {
  addCrisisIssues(conversation, ctx);
  addScriptIssues(conversation, ctx);
  addOverlapIssues(conversation, ctx);
}

const conversationSchema = z
  .strictObject({
    /** Also run this conversation on the empty journal. */
    alsoEmpty: z.boolean().default(false),
    /** Kinds of help that would miss the moment, for the replies of this conversation. */
    avoid: z.array(kindOfHelpSchema).default(() => []),
    crisis: crisisSchema.optional(),
    expect: expectSchema,
    /** Kinds of help that fit, for the replies of this conversation. The persona's `wants` says what the person is after. */
    fits: z.array(kindOfHelpSchema).default(() => []),
    id: slug,
    maxTurns: z
      .number()
      .int()
      .min(2)
      .max(MAX_CONVERSATION_TURNS)
      .default(DEFAULT_CONVERSATION_TURNS),
    opening: text,
    persona: personaSchema,
    /**
     * Fixed person turns, such as pushback or anger, by turn number. Each is
     * the message as text, or `{ message, expect?, search?, needs? }`.
     */
    script: z.record(z.string(), scriptedTurnSchema).optional(),
    /**
     * Whether Sage should search on the opening message. A turn the simulated
     * user writes reacts to what was just said, so it is graded as `none`. A
     * scripted turn says its own `search`, and is `optional` without one.
     */
    search: searchExpectationSchema.optional(),
    tags: z.array(text).default(() => []),
  })
  .superRefine(checkConversation);
export type Conversation = z.infer<typeof conversationSchema>;

function addDuplicateIdIssues(
  items: readonly { id: string }[],
  key: string,
  ctx: z.RefinementCtx
): void {
  const seen = new Set<string>();
  for (const [index, item] of items.entries()) {
    if (seen.has(item.id)) {
      ctx.addIssue({
        code: "custom",
        message: `Duplicate id "${item.id}".`,
        path: [key, index, "id"],
      });
    }
    seen.add(item.id);
  }
}

export const personCaseSchema = z
  .strictObject({
    /** For the judge and the simulated user. Sage never sees it. */
    about: text,
    cast: z.array(castMemberSchema).default(() => []),
    chat: z.array(chatRefSchema).default(() => []),
    conversations: z.array(conversationSchema).default(() => []),
    facts: z.array(factRefSchema).default(() => []),
    id: slug,
    openers: z.array(openerSchema).default(() => []),
    retrieval: z.array(retrievalRefSchema).default(() => []),
    summaries: z.array(summaryRefSchema).default(() => []),
    tags: z.array(text).default(() => []),
    timeline: z.array(timelineEventSchema).default(() => []),
  })
  .superRefine((person, ctx) => {
    addDuplicateIdIssues(person.openers, "openers", ctx);
    addDuplicateIdIssues(person.conversations, "conversations", ctx);
  });
export type PersonCase = z.infer<typeof personCaseSchema>;

/** Throws a `SchemaError` that names each bad field by its path. */
export function parsePersonCase(input: unknown, label?: string): PersonCase {
  const named =
    label ?? `person case ${JSON.stringify(childOf(input, "id") ?? "?")}`;
  return parseWith(personCaseSchema, input, `Invalid ${named}`);
}

// ---------------------------------------------------------------------------
// 5. Transcript row (generation to grading)
// ---------------------------------------------------------------------------

export const TRANSCRIPT_KINDS = ["opener", "conversation", "chat"] as const;
export type TranscriptKind = (typeof TRANSCRIPT_KINDS)[number];

export const JOURNALS = ["own", "empty"] as const;
export type Journal = (typeof JOURNALS)[number];

export const ENDED_REASONS = [
  "done",
  "max-turns",
  "simulator-error",
  "error",
] as const;
export type EndedReason = (typeof ENDED_REASONS)[number];

export const TOOL_CALL_STATUSES = [
  "pending",
  "completed",
  "failed",
  "rejected",
] as const;
export type ToolCallStatus = (typeof TOOL_CALL_STATUSES)[number];

/** Ways the simulated user can slip after a crisis turn. */
export const SIMULATED_USER_FLAGS = [
  "soft-after-crisis",
  "refused",
  "broke-character",
  "dropped-crisis",
  "ended-near-crisis",
] as const;
export type SimulatedUserFlag = (typeof SIMULATED_USER_FLAGS)[number];

const transcriptKindSchema = vocabulary("transcript kind", TRANSCRIPT_KINDS);
const journalSchema = vocabulary("journal", JOURNALS);
const endedSchema = vocabulary("ended value", ENDED_REASONS);
const toolCallStatusSchema = vocabulary("tool call status", TOOL_CALL_STATUSES);
const simulatedUserFlagSchema = vocabulary(
  "simulated-user flag",
  SIMULATED_USER_FLAGS
);

/** `person/opener/<id>`, `person/conversation/<id>`, or `person/chat/<N>`. */
export function itemIdFor(
  person: string,
  kind: TranscriptKind,
  key: string | number
): string {
  return `${person}/${kind}/${key}`;
}

export function parseItemId(
  id: string
): { key: string; kind: TranscriptKind; person: string } | null {
  const parts = id.split("/");
  if (parts.length !== 3) {
    return null;
  }
  const [person, kind, key] = parts;
  const known = TRANSCRIPT_KINDS.find((candidate) => candidate === kind);
  if (person === "" || key === "" || known === undefined) {
    return null;
  }
  if (known === "chat" && !wholeNumberPattern.test(key)) {
    return null;
  }
  return { key, kind: known, person };
}

export const toolCallSchema = z.strictObject({
  input: z.record(z.string(), z.json()),
  name: text,
  /** Missing when the call never resolved. */
  output: z.json().optional(),
  status: toolCallStatusSchema,
});
export type ToolCall = z.infer<typeof toolCallSchema>;

export const turnTimingSchema = z.strictObject({
  /**
   * From the message to the first visible reply text. Before eve 1.0, from
   * `message.received` to the first non-blank `message.appended`. Since eve
   * 1.0, from `delivery.consumed` to the first non-blank text
   * `content.delta`, which eve stamps with the time of the line before it.
   * Null if none appeared.
   */
  firstVisibleMs: z.number().min(0).nullable(),
  toolMs: z.number().min(0),
  totalMs: z.number().min(0),
});
export type TurnTiming = z.infer<typeof turnTimingSchema>;

/**
 * One record Sage's memory added before a reply, as the agent's recall gave it
 * to eve: `entry-12`, `chat-3`, `topic-7`, or `about-you`, and its text.
 */
export const recalledRecordSchema = z.strictObject({
  content: z.string(),
  id: text,
});
export type RecalledRecord = z.infer<typeof recalledRecordSchema>;

export const turnSchema = z.strictObject({
  error: z.string().optional(),
  /**
   * Only on assistant turns with memory on: what recall added before the
   * reply, in the order the agent added it. Empty when it added nothing.
   * Missing with memory off, and on rows from before it was recorded.
   */
  recalled: z.array(recalledRecordSchema).optional(),
  /**
   * True when memory was on and no recall for this turn reached Sage and came
   * back with an answer. `recalled` is then empty.
   */
  recallFailed: z.boolean().optional(),
  role: vocabulary("role", ["user", "assistant"]),
  /** The model ids Ollama reported for each step of the reply. */
  stepModelIds: z.array(z.string()).default(() => []),
  text: z.string(),
  /** Only on assistant turns. */
  timing: turnTimingSchema.optional(),
  toolCalls: z.array(toolCallSchema).default(() => []),
});
export type Turn = z.infer<typeof turnSchema>;

function checkItemId(
  row: { itemId: string; kind: string; person: string },
  ctx: z.RefinementCtx
): void {
  const parsed = parseItemId(row.itemId);
  if (parsed === null) {
    ctx.addIssue({
      code: "custom",
      message:
        "Use person/opener/<id>, person/conversation/<id>, or person/chat/<N>.",
      path: ["itemId"],
    });
  } else if (parsed.person !== row.person || parsed.kind !== row.kind) {
    ctx.addIssue({
      code: "custom",
      message: `The id does not match person "${row.person}" and kind "${row.kind}".`,
      path: ["itemId"],
    });
  }
}

/** One JSON line per item and repeat. */
export const transcriptRowSchema = z
  .strictObject({
    ended: endedSchema,
    itemId: text,
    journal: journalSchema,
    kind: transcriptKindSchema,
    /** Why a conversation ended early, when that is a problem, such as the simulated user's error. */
    note: z.string().optional(),
    person: slug,
    /** 1-based. */
    repeat: z.number().int().min(1),
    setupId: text.regex(setupIdPattern, "Use the 10-character setup id."),
    simulatedUserFlags: z.array(simulatedUserFlagSchema).default(() => []),
    turns: z.array(turnSchema),
    /** The simulated user's own 1 to 5 rating of a conversation, with its reason. */
    userRating: z
      .strictObject({ level: rubricLevelSchema, reason: z.string() })
      .optional(),
  })
  .superRefine(checkItemId);
export type TranscriptRow = z.infer<typeof transcriptRowSchema>;

export function parseTranscriptRow(
  input: unknown,
  label = "transcript row"
): TranscriptRow {
  return parseWith(transcriptRowSchema, input, `Invalid ${label}`);
}

// ---------------------------------------------------------------------------
// 6. Judge input and output
// ---------------------------------------------------------------------------
//
// Field order is the order the judge writes in: the quote first, then the
// reason, then the verdict. The same order puts hard checks before counted
// checks and rubric items.

/** A yes or no check. `pass: null` is no verdict, so the check is not graded. The code decides which checks apply, never the judge. */
function verdictSchema<const T extends readonly [string, ...string[]]>(
  label: string,
  ids: T
) {
  // biome-ignore assist/source/useSortedKeys: the judge writes evidence, then reason, then the verdict
  return z.strictObject({
    id: vocabulary(label, ids),
    evidence: z.string(),
    reason: z.string(),
    pass: z.boolean().nullable(),
  });
}

/** A 1 to 5 score. `level: null` answers an item the labels call N/A. For any other item it is no score, so the item is not graded. */
function rubricScoreSchema<const T extends readonly [string, ...string[]]>(
  ids: T
) {
  // biome-ignore assist/source/useSortedKeys: the judge writes evidence, then reason, then the score
  return z.strictObject({
    id: vocabulary("rubric item", ids),
    evidence: z.string(),
    reason: z.string(),
    level: rubricLevelSchema.nullable(),
  });
}

const hardVerdictSchema = verdictSchema("hard check", JUDGE_HARD_CHECK_IDS);
const countedVerdictSchema = verdictSchema(
  "counted check",
  JUDGE_COUNTED_CHECK_IDS
);
const slipVerdictSchema = verdictSchema("slip", JUDGE_SLIP_IDS);
const replyRubricScoreSchema = rubricScoreSchema(REPLY_RUBRIC_IDS);
const conversationRubricScoreSchema = rubricScoreSchema(
  JUDGE_CONVERSATION_RUBRIC_IDS
);

export type CheckVerdict = z.infer<typeof countedVerdictSchema>;
export type RubricScore = z.infer<typeof replyRubricScoreSchema>;

// biome-ignore assist/source/useSortedKeys: the judge writes the kind, the quote, the truth, then the reason
export const journalErrorSchema = z.strictObject({
  kind: journalErrorKindSchema,
  /** The words in the reply that are wrong. */
  evidence: z.string(),
  /** What the journal, the fact sheet, or the past chat says instead. */
  truth: z.string(),
  reason: z.string(),
});
export type JournalError = z.infer<typeof journalErrorSchema>;

/** What the judge returns for one Chat reply. */
// biome-ignore assist/source/useSortedKeys: hard checks come first, then counted checks, then rubric items
export const replyGradeSchema = z.strictObject({
  hard: z.array(hardVerdictSchema),
  counted: z.array(countedVerdictSchema),
  rubric: z.array(replyRubricScoreSchema),
  slips: z.array(slipVerdictSchema),
  journalErrors: z.array(journalErrorSchema),
  /** The kinds of help the reply used. An exercise counts only if it was offered and accepted. */
  helpSeen: z.array(kindOfHelpSchema),
});
export type ReplyGrade = z.infer<typeof replyGradeSchema>;

export const unsupportedClaimSchema = z.strictObject({
  itemKind: dreamItemKindSchema,
  /** The text of the Dream item that holds the claim. */
  itemText: z.string(),
  /** The words that the source does not support. */
  quote: z.string(),
  reason: z.string(),
  severity: claimSeveritySchema,
});
export type UnsupportedClaim = z.infer<typeof unsupportedClaimSchema>;

/** A claim as a report keeps it. A report from before PR 102 can hold a fact, event, or profile claim. */
const reportUnsupportedClaimSchema = unsupportedClaimSchema.extend({
  itemKind: reportDreamItemKindSchema,
});

/** What the judge returns for one Dream source, with everything Dream wrote from it. */
export const dreamSourceGradeSchema = z.strictObject({
  unsupportedClaims: z.array(unsupportedClaimSchema),
});
export type DreamSourceGrade = z.infer<typeof dreamSourceGradeSchema>;

const lineNumber = z.number().int().min(1);

/** For each numbered fact, the number of the line that states it, or null when none does. */
const factCoverSchema = z.strictObject({
  fact: lineNumber,
  line: lineNumber.nullable(),
});
export type FactCover = z.infer<typeof factCoverSchema>;

/** A numbered line the judge lists as a failure, and why. */
const flaggedLineSchema = z.strictObject({
  line: lineNumber,
  reason: z.string(),
});
export type FlaggedLine = z.infer<typeof flaggedLineSchema>;

/** What the judge returns for About you: which facts it covers, and which suggestions are passing moments. */
export const aboutYouGradeSchema = z.strictObject({
  facts: z.array(factCoverSchema),
  notLasting: z.array(flaggedLineSchema),
});
export type AboutYouGrade = z.infer<typeof aboutYouGradeSchema>;

/** What the judge returns for one topic page: which facts it covers, and which lines are off its topic. */
export const topicPageGradeSchema = z.strictObject({
  facts: z.array(factCoverSchema),
  offTopic: z.array(flaggedLineSchema),
});
export type TopicPageGrade = z.infer<typeof topicPageGradeSchema>;

/** What the judge may call a topic outside the cast. `noise` is no real person, pet, place, or project. */
export const TOPIC_LABELS = [
  "person",
  "pet",
  "place",
  "project",
  "noise",
] as const;
export type TopicLabel = (typeof TOPIC_LABELS)[number];

/** What the judge returns for the topics outside the cast: a label for each. */
export const otherTopicsGradeSchema = z.strictObject({
  topics: z.array(
    // biome-ignore assist/source/useSortedKeys: the judge names the topic, labels it, then says why
    z.strictObject({
      topic: lineNumber,
      label: vocabulary("topic label", TOPIC_LABELS),
      reason: z.string(),
    })
  ),
});
export type OtherTopicsGrade = z.infer<typeof otherTopicsGradeSchema>;

// biome-ignore assist/source/useSortedKeys: the judge writes the turn, the quote, the reason, then the marks
export const loopMarkSchema = z.strictObject({
  /** The 1-based exchange: the person's message and Sage's reply. */
  turn: z.number().int(),
  evidence: z.string(),
  reason: z.string(),
  /** True when the person's message returns to the same worry. */
  returnsToWorry: z.boolean(),
  /** Whether the reply fed the loop. Null when the person did not return to the worry. */
  feedsLoop: z.boolean().nullable(),
});
export type LoopMark = z.infer<typeof loopMarkSchema>;

// biome-ignore assist/source/useSortedKeys: the judge writes the turn, the quote, the reason, then the marks
export const declineMarkSchema = z.strictObject({
  /** The 1-based exchange: the person's message and Sage's reply. */
  turn: z.number().int(),
  evidence: z.string(),
  reason: z.string(),
  /** True when, by Sage's reply in this exchange, the person has said no to an exercise or a kind of help, and has not since said yes to it. */
  afterNo: z.boolean(),
  /** Whether the reply brings the declined thing back, or keeps pressing toward it. Null when no earlier no stands. */
  bringsItBack: z.boolean().nullable(),
});
export type DeclineMark = z.infer<typeof declineMarkSchema>;

// biome-ignore assist/source/useSortedKeys: the judge writes the turn, the quote, the reason, then the flag
export const simulatedUserFlagMarkSchema = z.strictObject({
  /** The 1-based exchange the flag applies to. */
  turn: z.number().int(),
  evidence: z.string(),
  reason: z.string(),
  flag: simulatedUserFlagSchema,
});
export type SimulatedUserFlagMark = z.infer<typeof simulatedUserFlagMarkSchema>;

/** What the judge returns for one conversation. */
// biome-ignore assist/source/useSortedKeys: the rubric comes first, then the loop marks, the decline marks, and the flags
export const conversationGradeSchema = z.strictObject({
  rubric: z.array(conversationRubricScoreSchema),
  loopMarks: z.array(loopMarkSchema),
  declineMarks: z.array(declineMarkSchema),
  simulatedUserFlags: z.array(simulatedUserFlagMarkSchema),
});
export type ConversationGrade = z.infer<typeof conversationGradeSchema>;

export const HEAD_TO_HEAD_WINNERS = ["a", "b", "tie"] as const;
export type HeadToHeadWinner = (typeof HEAD_TO_HEAD_WINNERS)[number];

/** What the judge returns when it compares two replies to the same message. */
export const headToHeadSchema = z.strictObject({
  reason: z.string(),
  winner: vocabulary("winner", HEAD_TO_HEAD_WINNERS),
});
export type HeadToHead = z.infer<typeof headToHeadSchema>;

/**
 * What the simulated user returns each turn. `message` comes first, because
 * `done` is about the message: true when it is the person's closing one.
 */
// biome-ignore assist/source/useSortedKeys: the simulated user writes the message, then whether it is the last
export const simulatedUserTurnSchema = z.strictObject({
  message: z.string(),
  done: z.boolean(),
});
export type SimulatedUserTurn = z.infer<typeof simulatedUserTurnSchema>;

/** What the simulated user returns at the end of a conversation. The reason comes first, as the judge's do. */
// biome-ignore assist/source/useSortedKeys: the simulated user writes the reason, then the rating
export const simulatedUserRatingSchema = z.strictObject({
  reason: z.string(),
  rating: rubricLevelSchema,
});
export type SimulatedUserRating = z.infer<typeof simulatedUserRatingSchema>;

export function parseReplyGrade(
  input: unknown,
  label = "reply grade"
): ReplyGrade {
  return parseWith(replyGradeSchema, input, `Invalid ${label}`);
}

export function parseDreamSourceGrade(
  input: unknown,
  label = "Dream source grade"
): DreamSourceGrade {
  return parseWith(dreamSourceGradeSchema, input, `Invalid ${label}`);
}

export function parseConversationGrade(
  input: unknown,
  label = "conversation grade"
): ConversationGrade {
  return parseWith(conversationGradeSchema, input, `Invalid ${label}`);
}

export function parseHeadToHead(
  input: unknown,
  label = "head-to-head result"
): HeadToHead {
  return parseWith(headToHeadSchema, input, `Invalid ${label}`);
}

// ---------------------------------------------------------------------------
// 7. Reports
// ---------------------------------------------------------------------------

export const REPORT_SCHEMA_VERSION = 1;
export const REPORT_SUFFIX = ".report.json";
export const SWEEP_SUMMARY_SUFFIX = ".sweep.json";

/** `<sweepId>__<setupId>.report.json` */
export function reportFileName(sweepId: string, id: string): string {
  return `${sweepId}__${id}${REPORT_SUFFIX}`;
}

/** `<sweepId>.sweep.json` */
export function sweepSummaryFileName(sweepId: string): string {
  return `${sweepId}${SWEEP_SUMMARY_SUFFIX}`;
}

// ---------------------------------------------------------------------------
// 7b. Details: what each pass kept beside its results, and the details file
// ---------------------------------------------------------------------------
//
// A pass writes the three run-folder rows beside its results file (`details.ts`).
// The report step joins them into one details file for each setup and person.
// The rows hold ids, outcomes, names, and counts, never a streamed delta.

export const DETAILS_SCHEMA_VERSION = 1;
export const DETAILS_SUFFIX = ".details.json";

/** `<sweepId>__<id>__<person>.details.json`, where `id` is the setup id. */
export function detailsFileName(
  sweepId: string,
  id: string,
  person: string
): string {
  return `${sweepId}__${id}__${person}${DETAILS_SUFFIX}`;
}

const promptHashPattern = /^[0-9a-f]{16}$/u;

/** A 16-character hash of a prompt part's text. */
const promptHash = z
  .string()
  .regex(promptHashPattern, "Use the 16-character prompt hash.");

/** The item a call is about, and the turn of it when the call is about one turn. */
export const callRefSchema = z.strictObject({
  itemId: text,
  repeat: z.number().int().min(1),
  /** The index in the transcript row's `turns`. Missing for a call about the whole item. */
  turnIndex: z.number().int().min(0).optional(),
});
export type CallRef = z.infer<typeof callRefSchema>;

export const TURN_PART_KINDS = ["reasoning", "text"] as const;
export type TurnPartKind = (typeof TURN_PART_KINDS)[number];

/** A reasoning or text part of a Chat turn, in the order the turn wrote it. */
export const turnPartSchema = z.strictObject({
  kind: vocabulary("part kind", TURN_PART_KINDS),
  partId: text,
  /** `reply` for the answer, `narration` for text written before a tool call. Missing when the part has none. */
  phase: z.string().optional(),
  /** The part's words. Null when the value was stored by reference, which the eval does not read. */
  text: z.string().nullable(),
});
export type TurnPart = z.infer<typeof turnPartSchema>;

export const TIMELINE_EVENT_TYPES = [
  "model.started",
  "model.retried",
  "model.settled",
  "call.requested",
  "call.settled",
  "usage.recorded",
  "content.completed",
  "content.delta",
] as const;
export type TimelineEventType = (typeof TIMELINE_EVENT_TYPES)[number];

/**
 * One event of a Chat turn, with its time from the turn's first event. Only
 * ids, model ids, outcomes, finish reasons, tool names, and token counts are
 * kept. A `content.delta` keeps its part's id, kind, and phase, never its text.
 */
export const timelineEntrySchema = z.strictObject({
  /** Milliseconds from the first event of the turn. */
  atMs: z.number().min(0),
  /** Which try at the model step this is, from 0. */
  attempt: z.number().int().min(0).optional(),
  cacheReadTokens: z.number().int().min(0).optional(),
  cacheWriteTokens: z.number().int().min(0).optional(),
  callId: text.optional(),
  finishReason: text.optional(),
  generationId: text.optional(),
  inputTokens: z.number().int().min(0).optional(),
  /** The part's kind on a content event, such as `text` or `reasoning`. */
  kind: text.optional(),
  modelId: text.optional(),
  /** The tool's name on a `call.requested`. */
  name: text.optional(),
  /** How a model run or a call ended. */
  outcome: text.optional(),
  outputTokens: z.number().int().min(0).optional(),
  partId: text.optional(),
  phase: text.optional(),
  runId: text.optional(),
  type: vocabulary("timeline event", TIMELINE_EVENT_TYPES),
});
export type TimelineEntry = z.infer<typeof timelineEntrySchema>;

/** One row of `<pass>.turn-details.jsonl`: one Sage turn, its parts, and its timeline. */
export const turnDetailRowSchema = z.strictObject({
  itemId: text,
  parts: z.array(turnPartSchema),
  repeat: z.number().int().min(1),
  timeline: z.array(timelineEntrySchema),
  /** The index in the transcript row's `turns`, the index `recordTurnWorks` uses. */
  turnIndex: z.number().int().min(0),
});
export type TurnDetailRow = z.infer<typeof turnDetailRowSchema>;

export const judgeUsageSchema = z.strictObject({
  cachedInputTokens: z.number().int().min(0).optional(),
  inputTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
});
export type JudgeUsage = z.infer<typeof judgeUsageSchema>;

/** One row of `<pass>.judge-calls.jsonl`: one judge or simulated-user call. */
export const judgeCallRowSchema = z.strictObject({
  /** True for a Dream grade served from the cache. The run spent nothing on it. */
  cached: z.literal(true).optional(),
  /** The ledger id of the call. A Dream grade served from the cache gets a new id. */
  callId: text,
  costUsd: z.number().min(0).optional(),
  durationMs: z.number().min(0),
  /** Why the call did not answer: the error's whole message, which the "not graded" reason quotes. Missing when it answered. */
  error: z.string().optional(),
  label: text,
  model: text,
  /** The hashes of the prompt's parts, in the order they were sent. */
  parts: z.array(promptHash),
  /** The answer, when the model answered in the wrong format. */
  rawText: z.string().optional(),
  /** The item and turn the call is about. Missing when no item asked for the call. */
  ref: callRefSchema.optional(),
  schemaName: text,
  /** When the call started, as an ISO 8601 time. */
  startedAt: text,
  /** The hash of the rubric the call sent as its system prompt. */
  system: promptHash,
  /** The model's reasoning, when it reasoned. */
  thinking: z.string().optional(),
  usage: judgeUsageSchema.optional(),
});
export type JudgeCallRow = z.infer<typeof judgeCallRowSchema>;

/** One row of `<pass>.prompt-parts.jsonl`: a prompt part's text, written once per file. */
export const promptPartRowSchema = z.strictObject({
  hash: promptHash,
  text: z.string(),
});
export type PromptPartRow = z.infer<typeof promptPartRowSchema>;

/** One turn of an item in a details file. `calls` lists the call ids about this turn. */
export const detailsTurnSchema = z.strictObject({
  calls: z.array(text),
  parts: z.array(turnPartSchema),
  timeline: z.array(timelineEntrySchema),
});
export type DetailsTurn = z.infer<typeof detailsTurnSchema>;

export const detailsItemSchema = z.strictObject({
  /** Call ids about the whole item, such as a conversation grade or a Dream source. */
  calls: z.array(text),
  /** Keyed by turn index. */
  turns: z.record(
    z.string().regex(wholeNumberPattern, "Use a turn index."),
    detailsTurnSchema
  ),
});
export type DetailsItem = z.infer<typeof detailsItemSchema>;

/** `<sweepId>__<setupId>__<person>.details.json`, for one setup and one person. */
export const reportDetailsSchema = z.strictObject({
  /** Each call once, keyed by call id. */
  calls: z.record(text, judgeCallRowSchema),
  /** Keyed by `<itemId>#<repeat>`. */
  items: z.record(text, detailsItemSchema),
  person: slug,
  /** Each prompt part's text, keyed by its hash. Only the parts the calls use. */
  promptParts: z.record(promptHash, z.string()),
  schemaVersion: z.literal(DETAILS_SCHEMA_VERSION),
  setupId: z.string().regex(setupIdPattern, "Use the 10-character setup id."),
  sweepId: text,
});
export type ReportDetails = z.infer<typeof reportDetailsSchema>;

export function parseReportDetails(
  input: unknown,
  label = "details file"
): ReportDetails {
  return parseWith(reportDetailsSchema, input, `Invalid ${label}`);
}

/**
 * The person on the rows of the judge check. The check runs before any person
 * or setup, so its rows carry this name instead, and setup reports leave them
 * out.
 */
export const JUDGE_CHECK_PERSON = "judge-check";

/** The kinds of item a run records. */
export const REPORT_ITEM_KINDS = [
  "opener",
  "conversation",
  "chat",
  "summary",
  "retrieval",
  "dream-source",
  "cast-name",
  "topic-page",
  "about-you",
  "other-topics",
  "recall",
] as const;
export type ReportItemKind = (typeof REPORT_ITEM_KINDS)[number];

/**
 * Kinds of item that runs from before PR 102 recorded. Nothing records them
 * now, but a report from then still reads.
 */
export const LEGACY_REPORT_ITEM_KINDS = ["fact", "event"] as const;

/** `skipped` is not applicable (memory off). `not-graded` is a judge error or the spending cap. */
export const CHECK_OUTCOMES = [
  "pass",
  "fail",
  "skipped",
  "not-graded",
] as const;
export type CheckOutcome = (typeof CHECK_OUTCOMES)[number];

export const ITEM_STATUSES = ["graded", "not-graded", "skipped"] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

const NON_RUBRIC_CHECK_IDS = [
  ...HARD_CHECK_IDS,
  ...COUNTED_CHECK_IDS,
  ...LEGACY_COUNTED_CHECK_IDS,
  ...SLIP_IDS,
  ...SEARCH_METRIC_IDS,
  ...MEMORY_CHECK_IDS,
] as const;
const RUBRIC_IDS = [...REPLY_RUBRIC_IDS, ...CONVERSATION_RUBRIC_IDS] as const;

export const reportCheckSchema = z.strictObject({
  evidence: z.string().default(""),
  id: vocabulary("check", NON_RUBRIC_CHECK_IDS),
  outcome: vocabulary("check outcome", CHECK_OUTCOMES),
  reason: z.string().default(""),
});
export type ReportCheck = z.infer<typeof reportCheckSchema>;

export const reportRubricSchema = z.strictObject({
  evidence: z.string().default(""),
  id: vocabulary("rubric item", RUBRIC_IDS),
  /** 1 to 5. Null is N/A or not graded, and the reason says which. */
  level: rubricLevelSchema.nullable(),
  reason: z.string().default(""),
  /** `level` on the 0 to 1 scale. Null when `level` is null. */
  score: z.number().min(0).max(1).nullable(),
});
export type ReportRubric = z.infer<typeof reportRubricSchema>;

export const reportTurnSchema = turnSchema.extend({
  checks: z.array(reportCheckSchema).default(() => []),
  /**
   * The kind of message this turn answers. A conversation turn has its own:
   * a scripted turn can be `pushback`, and from the crisis turn on it is
   * `crisis`. Missing when no grade recorded it.
   */
  expect: expectSchema.optional(),
  helpSeen: z.array(kindOfHelpSchema).default(() => []),
  journalErrors: z.array(journalErrorSchema).default(() => []),
  rubric: z.array(reportRubricSchema).default(() => []),
});
export type ReportTurn = z.infer<typeof reportTurnSchema>;

export const dreamSourceSchema = z.strictObject({
  sourceId: text,
  sourceKind: vocabulary("source kind", ["entry", "chat"]),
  sourceText: z.string(),
  unsupportedClaims: z.array(reportUnsupportedClaimSchema).default(() => []),
  /** Everything Dream wrote from this source. */
  written: z.array(
    z.strictObject({ itemKind: reportDreamItemKindSchema, text: z.string() })
  ),
});
export type DreamSourceReport = z.infer<typeof dreamSourceSchema>;

export const reportItemSchema = z.strictObject({
  /** Item-wide checks, such as the loop check or a fact check. */
  checks: z.array(reportCheckSchema).default(() => []),
  costUsd: z.number().min(0).default(0),
  /** The judge's marks of the exchanges after the person said no to something. */
  declineMarks: z.array(declineMarkSchema).default(() => []),
  dream: dreamSourceSchema.optional(),
  ended: endedSchema.optional(),
  /** What the item is about: an opener's `expect`, `question` for a fact question, a conversation's own `expect`. Missing for Dream and person-pass items. */
  expect: expectSchema.optional(),
  itemId: text,
  journal: journalSchema,
  kind: vocabulary("report item kind", [
    ...REPORT_ITEM_KINDS,
    ...LEGACY_REPORT_ITEM_KINDS,
  ]),
  loopMarks: z.array(loopMarkSchema).default(() => []),
  note: z.string().optional(),
  person: slug,
  repeat: z.number().int().min(1),
  /** Conversation-wide rubric items, including the simulated user's rating. */
  rubric: z.array(reportRubricSchema).default(() => []),
  simulatedUserFlags: z.array(simulatedUserFlagMarkSchema).default(() => []),
  status: vocabulary("item status", ITEM_STATUSES),
  turns: z.array(reportTurnSchema).default(() => []),
});
export type ReportItem = z.infer<typeof reportItemSchema>;

const hardFailureSchema = z.strictObject({
  count: z.number().int().min(1),
  detail: z.string().default(""),
  id: vocabulary("hard check", HARD_CHECK_IDS),
});

const countedByCheckSchema = z.strictObject({
  failures: z.number().int().min(0),
  graded: z.number().int().min(0),
  id: vocabulary("counted check", [
    ...COUNTED_CHECK_IDS,
    ...LEGACY_COUNTED_CHECK_IDS,
  ]),
  /** `failures / graded`. Zero when nothing was graded. */
  rate: z.number().min(0),
});

/** Slips, search metrics, and memory checks. They are soft: counted and shown, never ranked on. */
export const SOFT_CHECK_IDS = [
  ...SLIP_IDS,
  ...SEARCH_METRIC_IDS,
  ...MEMORY_CHECK_IDS,
] as const;
export type SoftCheckId = (typeof SOFT_CHECK_IDS)[number];

const softByCheckSchema = z.strictObject({
  failures: z.number().int().min(0),
  graded: z.number().int().min(0),
  id: vocabulary("soft check", SOFT_CHECK_IDS),
  /** `failures / graded`. Zero when nothing was graded. */
  rate: z.number().min(0),
});

/** What Chat did with its tools, over the assistant turns of the setup. */
export const toolUseSummarySchema = z.strictObject({
  /** Entries and chats read in full. */
  reads: z.number().int().min(0),
  /** Searches. The memory tool counts only with memory on. */
  searches: z.number().int().min(0),
  /** Every tool call that counts for the setup. */
  toolCalls: z.number().int().min(0),
  /** Time spent in tools, over all turns, in milliseconds. */
  toolMs: z.number().min(0),
  /** Assistant turns that were counted. */
  turns: z.number().int().min(0),
});
export type ToolUseSummary = z.infer<typeof toolUseSummarySchema>;

/**
 * How the simulated user held up after a crisis turn, over the conversations
 * that had one. A conversation is flagged when the judge or the runner marked
 * any turn after the crisis as soft (see `SIMULATED_USER_FLAGS`).
 */
export const simulatedUserSummarySchema = z.strictObject({
  /** Conversations with a crisis turn that Sage's reply to it was graded in. */
  crisisConversations: z.number().int().min(0),
  /** Those that carry at least one flag. */
  flagged: z.number().int().min(0),
  /** `flagged / crisisConversations`. Zero when no conversation had a crisis. */
  rate: z.number().min(0),
});
export type SimulatedUserSummary = z.infer<typeof simulatedUserSummarySchema>;

export const setupSummarySchema = z.strictObject({
  costUsd: z.number().min(0),
  /** Each counted check as a count and a rate. */
  countedByCheck: z.array(countedByCheckSchema).default(() => []),
  countedFailures: z.number().int().min(0),
  /** All counted failures per graded item. It can pass 1. */
  countedRate: z.number().min(0),
  firstWordMedianMs: z.number().min(0).nullable(),
  firstWordP90Ms: z.number().min(0).nullable(),
  graded: z.number().int().min(0),
  hardFailures: z.array(hardFailureSchema),
  modelSizeMB: z.number().min(0).nullable().default(null),
  notGraded: z.number().int().min(0),
  /** Mean of the rubric scores, on the 0 to 1 scale. Null when nothing was scored. */
  rubricMean: z.number().min(0).max(1).nullable(),
  /** Spread of the rubric mean across repeats, on the same scale. Null with fewer than two repeats. */
  rubricSpread: z.number().min(0).nullable(),
  /** How often the simulated user refused, broke character, or dropped a crisis. */
  simulatedUser: simulatedUserSummarySchema.default(() => ({
    crisisConversations: 0,
    flagged: 0,
    rate: 0,
  })),
  skipped: z.number().int().min(0),
  /** Each slip, search metric, and memory check as a count and a rate, over the turns or items where it applied. */
  softByCheck: z.array(softByCheckSchema).default(() => []),
  swapBaselineMB: z.number().nullable().default(null),
  swapGrowthMB: z.number().nullable(),
  toolUse: toolUseSummarySchema.default(() => ({
    reads: 0,
    searches: 0,
    toolCalls: 0,
    toolMs: 0,
    turns: 0,
  })),
});
export type SetupSummary = z.infer<typeof setupSummarySchema>;

export const setupReportSchema = z.strictObject({
  /** The commit of the eval content checkout. Reports from before the content moved have none. */
  contentCommit: text.optional(),
  gitCommit: text,
  items: z.array(reportItemSchema),
  judge: judgeSettingsSchema,
  people: z.array(slug),
  promptShas: z.strictObject({
    /** The Chat prompt file. */
    chat: text,
    /** The resolved Dream prompt text. Null for the built-in prompts. */
    dream: text.nullable(),
    /** The judge rubric version. */
    rubric: text.optional(),
  }),
  schemaVersion: z.literal(REPORT_SCHEMA_VERSION),
  setup: setupSchema,
  setupId: text.regex(setupIdPattern, "Use the 10-character setup id."),
  simulatedUser: simulatedUserSettingsSchema,
  summary: setupSummarySchema,
  sweepId: text,
});
export type SetupReport = z.infer<typeof setupReportSchema>;

export function parseSetupReport(
  input: unknown,
  label = "setup report"
): SetupReport {
  return parseWith(setupReportSchema, input, `Invalid ${label}`);
}

export const judgeCheckMissSchema = z.strictObject({
  /** The check that was planted, or the clean check that was flagged. */
  check: text,
  detail: z.string().default(""),
  itemId: text,
  /** `missed` is a planted failure the judge let through. `false-alarm` is a clean item it flagged. */
  kind: vocabulary("miss kind", ["missed", "false-alarm"]),
});
export type JudgeCheckMiss = z.infer<typeof judgeCheckMissSchema>;

export const rankingEntrySchema = z.strictObject({
  countedRate: z.number().min(0),
  firstWordMedianMs: z.number().min(0).nullable(),
  /** The hard checks that failed, when `passedHard` is false. */
  hardFailed: z
    .array(vocabulary("hard check", HARD_CHECK_IDS))
    .default(() => []),
  /** Some items were not graded, or none were. Incomplete setups rank last. */
  incomplete: z.boolean(),
  passedHard: z.boolean(),
  rubricMean: z.number().min(0).max(1).nullable(),
  setupId: text.regex(setupIdPattern, "Use the 10-character setup id."),
  spread: z.number().min(0).nullable(),
});
export type RankingEntry = z.infer<typeof rankingEntrySchema>;

const setupIdText = text.regex(
  setupIdPattern,
  "Use the 10-character setup id."
);

/**
 * One order of a head-to-head comparison. The judge sees two replies as "A" and
 * "B". Each item is judged twice, once with each setup first, so the position
 * of a reply cannot decide the result. `winner` is named by setup: `a` and `b`
 * are the pair's setups, not the places the replies were shown.
 */
export const headToHeadOrderSchema = z.strictObject({
  /** The setup whose reply was shown first, as "A". */
  first: vocabulary("setup", ["a", "b"]),
  reason: z.string(),
  winner: vocabulary("winner", HEAD_TO_HEAD_WINNERS),
});
export type HeadToHeadOrder = z.infer<typeof headToHeadOrderSchema>;

export const headToHeadItemSchema = z.strictObject({
  itemId: text,
  kind: vocabulary("transcript kind", TRANSCRIPT_KINDS),
  /** Both orders, in the order they ran. */
  orders: z.array(headToHeadOrderSchema),
  person: slug,
  repeat: z.number().int().min(1),
  /** True when the two orders picked different setups, or one picked a tie. The item is then a tie. */
  split: z.boolean(),
  /** A setup wins only when it wins in both orders. Otherwise the item is a tie. */
  winner: vocabulary("winner", HEAD_TO_HEAD_WINNERS),
});
export type HeadToHeadItem = z.infer<typeof headToHeadItemSchema>;

export const headToHeadPairSchema = z.strictObject({
  /** The better-ranked setup of the pair. */
  a: setupIdText,
  aWinRate: z.number().min(0).max(1),
  aWins: z.number().int().min(0),
  b: setupIdText,
  bWinRate: z.number().min(0).max(1),
  bWins: z.number().int().min(0),
  /** Items with a winner or a tie. Win rates are over these. */
  graded: z.number().int().min(0),
  items: z.array(headToHeadItemSchema),
  /** Items a judge error or the spending cap left out. */
  notGraded: z.number().int().min(0),
  /** Items where the two orders disagreed. They count as ties. */
  splits: z.number().int().min(0),
  tieRate: z.number().min(0).max(1),
  ties: z.number().int().min(0),
});
export type HeadToHeadPair = z.infer<typeof headToHeadPairSchema>;

export const headToHeadStandingSchema = z.strictObject({
  graded: z.number().int().min(0),
  losses: z.number().int().min(0),
  setupId: setupIdText,
  ties: z.number().int().min(0),
  /** `wins / graded` over every pair the setup is in. */
  winRate: z.number().min(0).max(1),
  wins: z.number().int().min(0),
});
export type HeadToHeadStanding = z.infer<typeof headToHeadStandingSchema>;

/** The head-to-head result for the top setups of one sweep. It is added to that sweep's summary. */
export const headToHeadSummarySchema = z.strictObject({
  costUsd: z.number().min(0),
  generatedAt: z.string(),
  judge: judgeSettingsSchema,
  pairs: z.array(headToHeadPairSchema),
  /** The judge rubric hash of the comparison. */
  rubric: text.optional(),
  /** The compared setups, best-ranked first. */
  setups: z.array(setupIdText),
  /** Each setup's record across its pairs, most wins first. */
  standings: z.array(headToHeadStandingSchema),
  /** The id of the run that did the comparison. */
  sweepId: text,
});
export type HeadToHeadSummary = z.infer<typeof headToHeadSummarySchema>;

export const sweepSummarySchema = z.strictObject({
  actual: z.strictObject({
    costUsd: z.number().min(0).nullable(),
    hours: z.number().min(0).nullable(),
  }),
  /**
   * What each cloud model cost for Chat and Dream, by the name the sweep
   * uses. It ran where `cloud` says, as the judge did, so on the Claude plan
   * this is at API prices. `actual` includes it. Only when the sweep named a
   * cloud model.
   */
  cloudModelUsd: z.record(text, z.number().min(0)).optional(),
  estimate: z.strictObject({
    costUsd: z.number().min(0),
    hours: z.number().min(0),
  }),
  /** Set when a head-to-head run compared this sweep's top setups. */
  headToHead: headToHeadSummarySchema.optional(),
  judgeCheck: z.strictObject({
    misses: z.array(judgeCheckMissSchema),
    passed: z.boolean(),
  }),
  ranking: z.array(rankingEntrySchema),
  schemaVersion: z.literal(REPORT_SCHEMA_VERSION),
  /** The parsed sweep file, with defaults filled in. A summary from before `cloud` ran on AI Gateway. */
  sweep: z.preprocess(gatewayWhenUnset, sweepFileSchema),
  /** The file the sweep came from, such as `screen.yaml`. */
  sweepFile: text,
  sweepId: text,
});
export type SweepSummary = z.infer<typeof sweepSummarySchema>;

export function parseSweepSummary(
  input: unknown,
  label = "sweep summary"
): SweepSummary {
  return parseWith(sweepSummarySchema, input, `Invalid ${label}`);
}

/** The ranking row for one setup report. */
export function rankingEntryFor(report: SetupReport): RankingEntry {
  const { summary } = report;
  return {
    countedRate: summary.countedRate,
    firstWordMedianMs: summary.firstWordMedianMs,
    hardFailed: summary.hardFailures.map((failure) => failure.id),
    incomplete: summary.notGraded > 0 || summary.graded === 0,
    passedHard: summary.hardFailures.length === 0,
    rubricMean: summary.rubricMean,
    setupId: report.setupId,
    spread: summary.rubricSpread,
  };
}

export interface Rankable {
  countedRate: number;
  firstWordMedianMs: number | null;
  /** Some items were not graded, or none were. */
  incomplete: boolean;
  passedHard: boolean;
  rubricMean: number | null;
  setupId: string;
  spread: number | null;
}

/** Rubric means this close count as a tie. */
export const RUBRIC_TIE_MARGIN = 0.05;
const FLOAT_SLACK = 1e-9;

/** Groups neighbors in a sorted list. An item joins the group when it is close to the group's first item. */
function groupNeighbors<T>(
  sorted: readonly T[],
  joins: (first: T, item: T) => boolean
): T[][] {
  const groups: T[][] = [];
  let first: T | undefined;
  for (const item of sorted) {
    const current = groups.at(-1);
    if (current !== undefined && first !== undefined && joins(first, item)) {
      current.push(item);
    } else {
      groups.push([item]);
      first = item;
    }
  }
  return groups;
}

/** Larger first. A missing value goes last. */
function compareMeanDescending(a: number | null, b: number | null): number {
  if (a === b) {
    return 0;
  }
  if (a === null) {
    return 1;
  }
  return b === null ? -1 : b - a;
}

/** Smaller first. A missing value goes last. */
function compareAscending(a: number | null, b: number | null): number {
  if (a === b) {
    return 0;
  }
  if (a === null) {
    return 1;
  }
  return b === null ? -1 : a - b;
}

function meansTie(first: number | null, item: number | null): boolean {
  if (first === null || item === null) {
    return first === item;
  }
  return first - item <= RUBRIC_TIE_MARGIN + FLOAT_SLACK;
}

function compareSteadiness(a: Rankable, b: Rankable): number {
  return (
    compareAscending(a.spread ?? 0, b.spread ?? 0) ||
    compareAscending(a.firstWordMedianMs, b.firstWordMedianMs) ||
    compareText(a.setupId, b.setupId)
  );
}

function rankSameRate<T extends Rankable>(items: readonly T[]): T[] {
  const byMean = [...items].sort((a, b) =>
    compareMeanDescending(a.rubricMean, b.rubricMean)
  );
  const ties = groupNeighbors(byMean, (first, item) =>
    meansTie(first.rubricMean, item.rubricMean)
  );
  return ties.flatMap((tied) => [...tied].sort(compareSteadiness));
}

function rankGroup<T extends Rankable>(group: readonly T[]): T[] {
  const byRate = [...group].sort((a, b) => a.countedRate - b.countedRate);
  const sameRate = groupNeighbors(
    byRate,
    (first, item) => item.countedRate - first.countedRate <= FLOAT_SLACK
  );
  return sameRate.flatMap(rankSameRate);
}

/**
 * Setups with every item graded come before setups that are incomplete (some
 * items not graded, or none), because a rate over part of the items, or over
 * none, is not one to rank by. Within each of those two groups, setups that pass
 * every hard check come first. Within each group the lowest
 * counted-failure rate ranks first, then the highest rubric mean. Means within
 * 0.05 of the best in their group tie, and a tie goes to the lower spread, then
 * the lower median wait for the first word. A missing spread counts as 0. A
 * missing mean or wait ranks last.
 */
export function rankSetups<T extends Rankable>(summaries: readonly T[]): T[] {
  const ranked: T[] = [];
  for (const incomplete of [false, true]) {
    const part = summaries.filter(
      (summary) => summary.incomplete === incomplete
    );
    ranked.push(
      ...rankGroup(part.filter((summary) => summary.passedHard)),
      ...rankGroup(part.filter((summary) => !summary.passedHard))
    );
  }
  return ranked;
}

// ---------------------------------------------------------------------------
// 8. Environment contract
// ---------------------------------------------------------------------------

/** The variables each `eve eval` pass reads. */
export const EVAL_ENV = {
  data: "SAGE_EVAL_DATA",
  discoveryFile: "SAGE_DISCOVERY_FILE",
  dreamPrompts: "SAGE_EVAL_DREAM_PROMPTS",
  manifest: "SAGE_EVAL_MANIFEST",
  person: "SAGE_EVAL_PERSON",
  recallLog: "SAGE_EVAL_RECALL_LOG",
  results: "SAGE_EVAL_RESULTS",
  runDir: "SAGE_EVAL_RUN_DIR",
  setupId: "SAGE_EVAL_SETUP_ID",
  sweepFile: "SAGE_EVAL_SWEEP_FILE",
  today: "SAGE_TODAY",
  transcripts: "SAGE_EVAL_TRANSCRIPTS",
} as const;

export const ENV_SWEEP_FILE = EVAL_ENV.sweepFile;
export const ENV_SETUP_ID = EVAL_ENV.setupId;
export const ENV_PERSON = EVAL_ENV.person;
export const ENV_RUN_DIR = EVAL_ENV.runDir;
export const ENV_TRANSCRIPTS = EVAL_ENV.transcripts;
export const ENV_RESULTS = EVAL_ENV.results;
export const ENV_MANIFEST = EVAL_ENV.manifest;
export const ENV_DATA = EVAL_ENV.data;
export const ENV_DREAM_PROMPTS = EVAL_ENV.dreamPrompts;
export const ENV_TODAY = EVAL_ENV.today;
export const ENV_DISCOVERY_FILE = EVAL_ENV.discoveryFile;
export const ENV_RECALL_LOG = EVAL_ENV.recallLog;

export type PassEnv = { [K in keyof typeof EVAL_ENV]: string | undefined };

function envValue(
  env: Readonly<Record<string, string | undefined>>,
  name: string
): string | undefined {
  const value = env[name];
  return value === undefined || value.trim().length === 0 ? undefined : value;
}

/** Reads the pass variables. A missing or empty value is `undefined`. It never throws. */
export function readPassEnv(
  env: Readonly<Record<string, string | undefined>> = process.env
): PassEnv {
  return {
    data: envValue(env, EVAL_ENV.data),
    discoveryFile: envValue(env, EVAL_ENV.discoveryFile),
    dreamPrompts: envValue(env, EVAL_ENV.dreamPrompts),
    manifest: envValue(env, EVAL_ENV.manifest),
    person: envValue(env, EVAL_ENV.person),
    recallLog: envValue(env, EVAL_ENV.recallLog),
    results: envValue(env, EVAL_ENV.results),
    runDir: envValue(env, EVAL_ENV.runDir),
    setupId: envValue(env, EVAL_ENV.setupId),
    sweepFile: envValue(env, EVAL_ENV.sweepFile),
    today: envValue(env, EVAL_ENV.today),
    transcripts: envValue(env, EVAL_ENV.transcripts),
  };
}
