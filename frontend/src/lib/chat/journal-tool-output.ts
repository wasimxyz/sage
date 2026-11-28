import { formatShortEntryDate, parseCalendarDate } from "../format-date.ts";

const calendarDate = /^\d{4}-\d{2}-\d{2}$/u;

export interface JournalToolSearchHit {
  date: string;
  id: number;
  title: string;
}

export interface JournalToolEntry {
  date: string;
  id: number;
  title: string;
}

export interface JournalSearchRange {
  from: string;
  to: string;
}

/**
 * The first row of a search card. `query` is the words searched for, which the
 * row sets apart. The rest is plain text, so the dates read like the words
 * around them: `lead` comes before the query and `rest` after it.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const prefixedEntryId = /^entry-([1-9]\d{0,15})$/u;

/**
 * The entry id in a tool result. Chat names entries `entry-12`. Chats saved
 * before that show a plain number. Null for anything else.
 */
export function readEntryId(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  if (typeof value !== "string") {
    return null;
  }
  const match = prefixedEntryId.exec(value);
  if (match === null) {
    return null;
  }
  const id = Number(match[1]);
  return Number.isSafeInteger(id) ? id : null;
}

function isCalendarDate(value: unknown): value is string {
  return (
    typeof value === "string" &&
    calendarDate.test(value) &&
    parseCalendarDate(value) !== null
  );
}

/** What the user searched for, or null when the search had no words. */
export function journalSearchQuery(input: unknown): string | null {
  if (!isRecord(input) || typeof input.query !== "string") {
    return null;
  }
  const query = input.query.trim();
  return query.length > 0 ? query : null;
}

/**
 * The entries a search found. A search by meaning comes back as a list. A
 * search with dates, or one that has a note for the model, comes back as an
 * object with the list under `entries`.
 */
export function journalSearchHits(
  output: unknown
): JournalToolSearchHit[] | null {
  const list = isRecord(output) ? output.entries : output;
  if (!Array.isArray(list)) {
    return null;
  }

  const hits: JournalToolSearchHit[] = [];
  for (const item of list) {
    const id = isRecord(item) ? readEntryId(item.id) : null;
    if (
      !(
        isRecord(item) &&
        id !== null &&
        typeof item.title === "string" &&
        typeof item.date === "string"
      )
    ) {
      return null;
    }
    hits.push({ date: item.date, id, title: item.title });
  }
  return hits;
}

/** The days a dated search covered, or null when it had no dates. */
export function journalSearchRange(output: unknown): JournalSearchRange | null {
  if (!(isRecord(output) && isRecord(output.range))) {
    return null;
  }
  const { from, to } = output.range;
  return isCalendarDate(from) && isCalendarDate(to) ? { from, to } : null;
}

function rangeText(range: JournalSearchRange, now: Date): string {
  const from = formatShortEntryDate(range.from, now);
  if (range.from === range.to) {
    return `on ${from}`;
  }
  return `from ${from} to ${formatShortEntryDate(range.to, now)}`;
}

/**
 * A search row's label: where it searched and, when it had words, what it
 * searched for, such as Searched journal for “sad”. `place` names where,
 * such as journal or chats.
 */
export function searchLabel(
  place: string,
  query: string | null,
  running = false
): string {
  const verb = running ? "Searching" : "Searched";
  const label =
    query === null ? `${verb} ${place}` : `${verb} ${place} for “${query}”`;
  return running ? `${label}…` : label;
}

/**
 * The first row of a search card: the days a search covered, such as
 * Entries from Thu, Oct 1 to Sat, Oct 31. Null when it had no dates. `things`
 * names what the card lists, such as Entries or Chats.
 */
export function journalSearchRangeText(
  range: JournalSearchRange | null,
  now = new Date(),
  things = "Entries"
): string | null {
  return range === null ? null : `${things} ${rangeText(range, now)}`;
}

export function journalEntryOutput(output: unknown): JournalToolEntry | null {
  const id = isRecord(output) ? readEntryId(output.id) : null;
  if (
    !(
      isRecord(output) &&
      id !== null &&
      typeof output.title === "string" &&
      typeof output.date === "string"
    )
  ) {
    return null;
  }
  return { date: output.date, id, title: output.title };
}
