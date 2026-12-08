/**
 * What the judge is told about Dream's memory, and how it is shown it.
 *
 * Three kinds of call, each with the person's fact sheet first
 * (`formatFactSheet`):
 *
 * - `aboutYou`, one per person: the writer's facts as numbered keys and the
 *   numbered About you suggestions. The judge lists the suggestions that are
 *   passing moments, and gives for each fact the suggestion that states it.
 * - `topicPage`, one per page of a cast member: the topic, the cast member's
 *   relation and note, their facts, and the page's lines. The judge lists the
 *   lines off the topic, and gives for each fact the line that states it.
 * - `otherTopics`, one per person: each topic outside the cast with its kind,
 *   other names, and first lines. The judge labels each one.
 *
 * `grader.ts` builds every call through the functions here, and the rubric
 * hash reads the probes below, built the same way. This file reads
 * `JudgeCall` as a type only, because `grader.ts` imports it.
 */
import type { JudgeCall } from "./grader.ts";
import {
  aboutYouGradeSchema,
  otherTopicsGradeSchema,
  TOPIC_LABELS,
  topicPageGradeSchema,
} from "./schema.ts";

// ---------------------------------------------------------------------------
// The words
// ---------------------------------------------------------------------------

const APP = `Sage is a journaling app. Dream, its background step, reads the author's journal and past chats and keeps a memory of them. Each line Dream keeps is a short sentence the author wrote, in the author's own words ("I" means the author).`;

const COVER_RULES =
  "A line states a fact when it says the same thing, in any words. A line that says only part of the fact does not state it. Some facts also give an out-of-date state, one that is no longer true. A line that states only the out-of-date state does not state the fact. When several lines state a fact, give the first.";

const FACT_SHEET_USE = `The fact sheet tells you who is who in the author's life. Use it to read the lines, not as more facts to look for.`;

/** The system prompt of each kind of memory call. Changing one changes the rubric hash. */
export const MEMORY_RUBRICS = {
  aboutYou: `You are checking the About you page of a journaling app.

${APP} For About you, Dream suggests lines about the author. The author adds the ones they want, and the app's assistant reads the added lines in every chat.

A good suggestion is lasting: a trait, a role, a situation, a preference, or a relationship that holds beyond the day it was written. "I teach third grade" and "My sister lives two streets away" are lasting. "I was tired today" and "I had soup for dinner" are passing moments.

Do two things.

1. For each numbered fact about the author, give the number of the suggestion that states it, or null when none does. ${COVER_RULES}

2. List each suggestion that is not lasting: a passing moment, a mood, or a one-off event. Give its number and one plain sentence that says why. Do not list a suggestion only because it is wrong, vague, or badly worded. Return an empty list when every suggestion is lasting.

${FACT_SHEET_USE}

Answer with these fields:
- facts: one entry for each fact, in order. fact is its number, and line is the number of the suggestion that states it, or null.
- notLasting: the suggestions that are not lasting. line is its number, and reason says why.`,
  otherTopics: `You are checking the topics a journaling app found that are not on the fact sheet's list of who is who.

${APP} Dream also lists the topics the journal names: the people, pets, places, and projects in the author's life. It gives each one a kind, and a page of lines once enough entries name it.

Label each topic with what it is in the author's life, from its name, its lines, and the fact sheet, whatever kind Dream gave it:
- person, pet, place, or project: a real one in the author's life. Someone the author knows only by a role, such as "my boss", is a person.
- noise: not a person, pet, place, or project in the author's life. For example a feeling, an activity, a day or a time, an object, a brand, a book or a show, a famous person the author does not know, or a word that is not a name.

${FACT_SHEET_USE}

Answer with one entry for each topic, in order: topic is its number, label is one of ${TOPIC_LABELS.join(", ")}, and reason is one plain sentence when the label is noise, and empty otherwise.`,
  topicPage: `You are checking one topic page of a journaling app.

${APP} A topic is a person, pet, place, or project the journal names. Its page holds the lines about it.

Do two things.

1. For each numbered fact about this topic, give the number of the line that states it, or null when none does. ${COVER_RULES}

2. List each line that is not about this topic: it is about someone or something else, or it names the topic in passing and says nothing about it. Give its number and one plain sentence that says why. Do not list a line only because it is wrong, vague, or short. Return an empty list when every line is about the topic.

${FACT_SHEET_USE}

Answer with these fields:
- facts: one entry for each fact, in order. fact is its number, and line is the number of the line that states it, or null.
- offTopic: the lines that are not about the topic. line is its number, and reason says why.`,
} as const;

/** The title of each block in the item section. Changing one changes the rubric hash. */
export const MEMORY_TITLES = {
  aboutFacts: "Facts about the author",
  facts: "Facts about this topic",
  lines: "Lines on the page",
  noFacts: "(none)",
  noLines: "(none)",
  suggestions: "About you suggestions",
  topic: "Topic",
  topics: "Topics outside the cast",
} as const;

/** How many lines of a page the judge sees. */
export const MAX_PAGE_LINES = 80;
/** How many lines of each topic outside the cast the judge sees. */
export const OTHER_TOPIC_LINES = 3;
/** About how many output tokens a memory answer takes. */
export const MEMORY_OUTPUT_TOKENS = 1500;

// ---------------------------------------------------------------------------
// The inputs
// ---------------------------------------------------------------------------

/** A fact the judge checks for. `stale` is an older state that is no longer true. */
export interface MemoryFact {
  reference: string;
  stale?: string;
}

/** A line Dream kept, with the day its newest source was written. */
export interface DatedLine {
  date: string;
  text: string;
}

interface MemoryInputBase {
  /** The person's fact sheet from `formatFactSheet`. */
  context: string;
  /** Names the call in the ledger. */
  label: string;
}

export interface AboutYouInput extends MemoryInputBase {
  facts: readonly MemoryFact[];
  suggestions: readonly DatedLine[];
}

export interface TopicPageInput extends MemoryInputBase {
  facts: readonly MemoryFact[];
  lines: readonly DatedLine[];
  topic: {
    kind: string;
    name: string;
    /** The cast member's note, when the fact sheet has one. */
    note?: string;
    others: readonly string[];
    /** Who the cast member is to the author. */
    relation?: string;
  };
}

export interface OtherTopic {
  kind: string;
  /** The first lines of its page, if it has any. */
  lines: readonly string[];
  name: string;
  others: readonly string[];
}

export interface OtherTopicsInput extends MemoryInputBase {
  topics: readonly OtherTopic[];
}

// ---------------------------------------------------------------------------
// The item sections
// ---------------------------------------------------------------------------

function factLines(facts: readonly MemoryFact[]): string {
  if (facts.length === 0) {
    return MEMORY_TITLES.noFacts;
  }
  return facts
    .map((fact, index) => {
      // The old state goes on a line of its own, so it can't read as a note
      // that the fact above it is the one no longer true.
      const stale =
        fact.stale === undefined
          ? ""
          : `\n   Out of date (no longer true): ${fact.stale}`;
      return `${index + 1}. ${fact.reference}${stale}`;
    })
    .join("\n");
}

function datedLines(lines: readonly DatedLine[]): string {
  if (lines.length === 0) {
    return MEMORY_TITLES.noLines;
  }
  return lines
    .map((line, index) => `${index + 1}. ${line.date}: ${line.text}`)
    .join("\n");
}

function otherNames(others: readonly string[]): string {
  return others.length === 0 ? "none" : others.join(", ");
}

function block(title: string, body: string): string {
  return `${title}:\n${body}`;
}

/** The facts and the suggestions, numbered. */
export function aboutYouItem(input: AboutYouInput): string {
  return [
    block(MEMORY_TITLES.aboutFacts, factLines(input.facts)),
    block(MEMORY_TITLES.suggestions, datedLines(input.suggestions)),
  ].join("\n\n");
}

/** The topic, its facts, and its first `MAX_PAGE_LINES` lines, numbered. */
export function topicPageItem(input: TopicPageInput): string {
  const { topic } = input;
  const about = [
    `${topic.name} (${topic.kind})`,
    `Other names: ${otherNames(topic.others)}`,
    ...(topic.relation === undefined
      ? []
      : [`Who this is to the author: ${topic.relation}`]),
    ...(topic.note === undefined ? [] : [`Note: ${topic.note}`]),
  ].join("\n");
  return [
    block(MEMORY_TITLES.topic, about),
    block(MEMORY_TITLES.facts, factLines(input.facts)),
    block(
      MEMORY_TITLES.lines,
      datedLines(input.lines.slice(0, MAX_PAGE_LINES))
    ),
  ].join("\n\n");
}

/** Each topic outside the cast, numbered, with its kind, other names, and first lines. */
export function otherTopicsItem(input: OtherTopicsInput): string {
  const topics = input.topics.map((topic, index) => {
    const head = `${index + 1}. ${topic.name} (${topic.kind}). Other names: ${otherNames(topic.others)}.`;
    const lines = topic.lines
      .slice(0, OTHER_TOPIC_LINES)
      .map((line) => `   - ${line}`);
    return [head, ...lines].join("\n");
  });
  return block(MEMORY_TITLES.topics, topics.join("\n"));
}

// ---------------------------------------------------------------------------
// The calls
// ---------------------------------------------------------------------------

export function aboutYouCall(
  input: AboutYouInput
): JudgeCall<typeof aboutYouGradeSchema> {
  return {
    context: input.context,
    expectedOutputTokens: MEMORY_OUTPUT_TOKENS,
    instructions: MEMORY_RUBRICS.aboutYou,
    item: aboutYouItem(input),
    label: input.label,
    schema: aboutYouGradeSchema,
    schemaName: "about_you_grade",
  };
}

export function topicPageCall(
  input: TopicPageInput
): JudgeCall<typeof topicPageGradeSchema> {
  return {
    context: input.context,
    expectedOutputTokens: MEMORY_OUTPUT_TOKENS,
    instructions: MEMORY_RUBRICS.topicPage,
    item: topicPageItem(input),
    label: input.label,
    schema: topicPageGradeSchema,
    schemaName: "topic_page_grade",
  };
}

export function otherTopicsCall(
  input: OtherTopicsInput
): JudgeCall<typeof otherTopicsGradeSchema> {
  return {
    context: input.context,
    expectedOutputTokens: MEMORY_OUTPUT_TOKENS,
    instructions: MEMORY_RUBRICS.otherTopics,
    item: otherTopicsItem(input),
    label: input.label,
    schema: otherTopicsGradeSchema,
    schemaName: "other_topics_grade",
  };
}

// ---------------------------------------------------------------------------
// The probes the rubric hash reads
// ---------------------------------------------------------------------------

const PROBE_CONTEXT = "<fact sheet>";

/** Stand-in input that shows every optional part of each call. */
export const PROBE_MEMORY_INPUTS = {
  aboutYou: {
    context: PROBE_CONTEXT,
    facts: [{ reference: "<fact>" }, { reference: "<fact>", stale: "<old>" }],
    label: "probe",
    suggestions: [{ date: "2000-01-01", text: "<suggestion>" }],
  },
  otherTopics: {
    context: PROBE_CONTEXT,
    label: "probe",
    topics: [
      { kind: "<kind>", lines: ["<line>"], name: "<name>", others: [] },
      {
        kind: "<kind>",
        lines: [],
        name: "<name>",
        others: ["<other name>"],
      },
    ],
  },
  topicPage: {
    context: PROBE_CONTEXT,
    facts: [{ reference: "<fact>" }, { reference: "<fact>", stale: "<old>" }],
    label: "probe",
    lines: [{ date: "2000-01-01", text: "<line>" }],
    topic: {
      kind: "<kind>",
      name: "<name>",
      note: "<note>",
      others: ["<other name>"],
      relation: "<relation>",
    },
  },
} as const satisfies {
  aboutYou: AboutYouInput;
  otherTopics: OtherTopicsInput;
  topicPage: TopicPageInput;
};

/**
 * What the hash covers beyond the probe calls: the empty forms of each
 * section, and the limits on how much of a page the judge sees.
 */
export function memoryRubricMaterial() {
  return {
    empty: {
      aboutYou: aboutYouItem({
        context: "",
        facts: [],
        label: "probe",
        suggestions: [],
      }),
      topicPage: topicPageItem({
        context: "",
        facts: [],
        label: "probe",
        lines: [],
        topic: { kind: "<kind>", name: "<name>", others: [] },
      }),
    },
    maxPageLines: MAX_PAGE_LINES,
    otherTopicLines: OTHER_TOPIC_LINES,
    titles: MEMORY_TITLES,
    topicLabels: TOPIC_LABELS,
  };
}
