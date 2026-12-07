/**
 * What Dream's memory holds, read from the throwaway Sage's `app.db`.
 *
 * The file is opened read-only, and every text column goes through `plain()`,
 * which refuses encrypted text. It reads the topics with their other names
 * and how many sources mention each, the lines on each page, and the About
 * you suggestions.
 *
 * The rules that decide what recall hands Chat are copied here from the Zig
 * core, so the memory eval can say why recall gave what it gave. A test reads
 * `src/topics.zig` and `src/recall.zig` and fails when a number below moves.
 */
import { DatabaseSync } from "node:sqlite";

import { plain } from "./dream-accuracy.ts";

/** A topic has a page once this many sources mention it (`page_min_sources`). */
export const PAGE_MIN_SOURCES = 3;
/**
 * A newest message with fewer words than this is too short for recall to
 * search for sources, unless it names a topic (`min_search_words`).
 */
export const MIN_SEARCH_WORDS = 6;
/** A turn recalls at most this many topic pages (`max_topics`). */
export const MAX_TOPICS = 3;
/** A turn recalls at most this many entries and chats, taken together (`max_sources`). */
export const MAX_SOURCES = 3;

/** One line on a page or on About you. */
export interface MemoryLine {
  /** The day its newest source was written, else the day it changed. `YYYY-MM-DD`. */
  date: string;
  id: number;
  origin: string;
  pinned: boolean;
  text: string;
}

export interface MemoryTopic {
  hidden: boolean;
  id: number;
  kind: string;
  /** The page's lines that are not hidden, oldest first. */
  lines: MemoryLine[];
  name: string;
  origin: string;
  /** Other names, such as a nickname. */
  others: string[];
  pinned: boolean;
  /** How many entries and chats mention it. */
  sources: number;
}

export interface MemoryStore {
  /** Dream's About you lines that are not hidden: the suggestions, and any added. */
  about: MemoryLine[];
  topics: MemoryTopic[];
}

/** A topic has a page when it is not hidden, and it is pinned or enough sources mention it. */
export function hasPage(
  topic: Pick<MemoryTopic, "hidden" | "pinned" | "sources">
): boolean {
  return !topic.hidden && (topic.pinned || topic.sources >= PAGE_MIN_SOURCES);
}

function numberOf(value: unknown): number {
  return typeof value === "number" ? value : Number(value);
}

function dayOf(newest: unknown, updatedAt: unknown): string {
  if (typeof newest === "string" && newest.length > 0) {
    return newest;
  }
  return typeof updatedAt === "string" ? updatedAt.slice(0, 10) : "";
}

const LINE_COLUMNS =
  "l.id AS id, l.topic_id AS topicId, l.text AS text, l.origin AS origin, l.pinned AS pinned, l.updated_at AS updatedAt, (SELECT max(s.said_on) FROM topic_line_source s WHERE s.line_id = l.id) AS newest";

function lineOf(row: Record<string, unknown>): MemoryLine {
  const id = numberOf(row.id);
  return {
    date: dayOf(row.newest, row.updatedAt),
    id,
    origin: String(row.origin),
    pinned: numberOf(row.pinned) === 1,
    text: plain(row.text, `Memory line ${id}`),
  };
}

/** Everything the memory eval reads, with the file opened read-only. */
export function readMemoryStore(dbPath: string): MemoryStore {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const others = new Map<number, string[]>();
    for (const row of db
      .prepare(
        "SELECT id, topic_id AS topicId, alias FROM topic_alias ORDER BY id"
      )
      .all() as Record<string, unknown>[]) {
      const topicId = numberOf(row.topicId);
      others.set(topicId, [
        ...(others.get(topicId) ?? []),
        plain(row.alias, `Topic ${topicId} other name`),
      ]);
    }
    const lines = new Map<number, MemoryLine[]>();
    const about: MemoryLine[] = [];
    for (const row of db
      .prepare(
        `SELECT ${LINE_COLUMNS} FROM topic_line l WHERE l.hidden = 0 ORDER BY l.id`
      )
      .all() as Record<string, unknown>[]) {
      const line = lineOf(row);
      if (row.topicId === null) {
        if (line.origin === "dream") {
          about.push(line);
        }
        continue;
      }
      const topicId = numberOf(row.topicId);
      lines.set(topicId, [...(lines.get(topicId) ?? []), line]);
    }
    const topics = (
      db
        .prepare(
          "SELECT t.id AS id, t.kind AS kind, t.name AS name, t.origin AS origin, t.pinned AS pinned, t.hidden AS hidden, (SELECT count(*) FROM topic_mention m WHERE m.topic_id = t.id) AS sources FROM topic t ORDER BY t.id"
        )
        .all() as Record<string, unknown>[]
    ).map((row): MemoryTopic => {
      const id = numberOf(row.id);
      return {
        hidden: numberOf(row.hidden) === 1,
        id,
        kind: String(row.kind),
        lines: lines.get(id) ?? [],
        name: plain(row.name, `Topic ${id} name`),
        origin: String(row.origin),
        others: others.get(id) ?? [],
        pinned: numberOf(row.pinned) === 1,
        sources: numberOf(row.sources),
      };
    });
    return { about, topics };
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------------------
// Names, the way the core matches them
// ---------------------------------------------------------------------------

const APOSTROPHES = /[‘’]/gu;
const SPACES = /[ \t\r\n]+/gu;
const LEADING_MARKS = /^[ "'([“”‘’]+/u;
const TRAILING_MARKS = /[.,;:!?"')\]“”‘’ ]+$/u;
const POSSESSIVE = /(?<=.)['’][sS]$/u;
const WORD_CHARACTER = /[\p{L}\p{M}\p{N}]/u;
const SPACE_RUN = /\s+/u;
const HAN_OR_KANA = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const UPPER_FIRST = /^\p{Lu}/u;
const WHITESPACE = /[ \t\r\n]+/u;

/**
 * A name as the core compares two names (`normalizeName` in
 * `src/topics.zig`): spaces collapsed, the marks around it and a possessive
 * `'s` cut off, the typographic apostrophe as the plain one, in lower case.
 */
export function normalizeName(name: string): string {
  let text = name.replace(SPACES, " ");
  for (;;) {
    const before = text;
    text = text
      .replace(LEADING_MARKS, "")
      .replace(TRAILING_MARKS, "")
      .replace(POSSESSIVE, "");
    if (text === before) {
      break;
    }
  }
  return text.replace(APOSTROPHES, "'").toLowerCase();
}

function isWordBreak(outside: string | undefined, inside: string): boolean {
  if (outside === undefined) {
    return true;
  }
  if (!WORD_CHARACTER.test(outside) || HAN_OR_KANA.test(outside)) {
    return true;
  }
  return !WORD_CHARACTER.test(inside) || HAN_OR_KANA.test(inside);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/**
 * Whether `name` is in `text` as a whole word or words, as `appearsInText` in
 * `src/topics.zig` reads it. A name that starts with a capital must match its
 * capitals, and one in lower case matches any case. The apostrophe ends a
 * word, so "Mom's" holds Mom. A space in the name matches any run of spaces
 * and line breaks.
 */
export function appearsInText(text: string, name: string): boolean {
  const wanted = name.replace(APOSTROPHES, "'").trim();
  if (wanted.length === 0) {
    return false;
  }
  const pattern = new RegExp(
    wanted.split(SPACE_RUN).map(escapeRegExp).join("\\s+"),
    UPPER_FIRST.test(wanted) ? "gu" : "giu"
  );
  const haystack = text.replace(APOSTROPHES, "'");
  const chars = [...wanted];
  const first = chars[0] ?? "";
  const last = chars.at(-1) ?? "";
  for (const match of haystack.matchAll(pattern)) {
    const start = match.index;
    const end = start + match[0].length;
    const before = [...haystack.slice(0, start)].at(-1);
    const [after] = [...haystack.slice(end)];
    if (isWordBreak(before, first) && isWordBreak(after, last)) {
      return true;
    }
  }
  return false;
}

/** Whether the topic's name, or one of its other names, is in `text`. */
export function namedIn(
  topic: Pick<MemoryTopic, "name" | "others">,
  text: string
): boolean {
  return [topic.name, ...topic.others].some((name) =>
    appearsInText(text, name)
  );
}

/** Words as recall counts them: runs split by spaces, tabs, and line breaks. */
export function wordCount(text: string): number {
  return text.split(WHITESPACE).filter((word) => word.length > 0).length;
}

/**
 * The topic Dream made for a cast member: one that is not hidden whose name,
 * or one of whose other names, is the cast member's name, compared the way the
 * core compares names. The one that most sources mention wins.
 */
export function topicForName(
  topics: readonly MemoryTopic[],
  name: string
): MemoryTopic | undefined {
  const key = normalizeName(name);
  if (key.length === 0) {
    return undefined;
  }
  const matches = topics.filter(
    (topic) =>
      !topic.hidden &&
      [topic.name, ...topic.others].some(
        (candidate) => normalizeName(candidate) === key
      )
  );
  return matches.sort((a, b) => b.sources - a.sources || a.id - b.id)[0];
}
