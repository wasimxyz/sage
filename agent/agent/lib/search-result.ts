import type { DateRange } from "./when";

interface Nearest {
  after: string | null;
  before: string | null;
}

// What Sage's journal search sends back. `total`, `unsummarized`, and
// `nearest` come only with a date range, so a missing count reads as 0.
// `unsummarized` counts the entries in the range that have words but neither a
// summary nor embedded text, so there is nothing for a search by meaning to
// read yet.
// `keywordOnly` is true when Sage could not embed the query, so the entries
// matched the words of the query alone.
interface Reply {
  belowCutoff: number;
  entries: unknown[];
  keywordOnly: boolean;
  matched: number;
  nearest: Nearest | null;
  total: number;
  unreadable: number;
  unsummarized: number;
}

export interface RangeResult {
  entries: unknown[];
  nearest?: Nearest;
  note?: string;
  range: DateRange;
  today: string;
}

function field(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object") {
    return undefined;
  }
  return Reflect.get(value, key);
}

function whole(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function dateOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function readReply(payload: unknown): Reply {
  const entries = field(payload, "entries");
  const nearest = field(payload, "nearest");
  return {
    belowCutoff: whole(field(payload, "belowCutoff")),
    entries: Array.isArray(entries) ? entries : [],
    keywordOnly: field(payload, "keywordOnly") === true,
    matched: whole(field(payload, "matched")),
    nearest:
      nearest === null || nearest === undefined
        ? null
        : {
            after: dateOrNull(field(nearest, "after")),
            before: dateOrNull(field(nearest, "before")),
          },
    total: whole(field(payload, "total")),
    unreadable: whole(field(payload, "unreadable")),
    unsummarized: whole(field(payload, "unsummarized")),
  };
}

// Tells the model that the answer came from the query's words alone, and what
// to do about it.
const keywordOnlyNote =
  "Search by meaning isn't working right now, so this found entries by the words in the query only. Try the exact words the user would have written.";

// "3 entries", or "3 more entries" with an adjective.
function countEntries(count: number, adjective = ""): string {
  return count === 1 ? `1 ${adjective}entry` : `${count} ${adjective}entries`;
}

// "3 entries have a summary this search can't compare", with the place
// ("in this range") when the search has one. A different embedding model left
// those summaries a vector of another length.
function unreadableNote(count: number, where = ""): string {
  const verb = count === 1 ? "has" : "have";
  return `${countEntries(count)}${where} ${verb} a summary this search can't compare, so it can't rank ${count === 1 ? "it" : "them"}.`;
}

function emptyRangeNote(range: DateRange, nearest: Nearest | null): string {
  const when =
    range.from === range.to
      ? `on ${range.from}`
      : `from ${range.from} to ${range.to}`;
  const dates = [nearest?.before, nearest?.after].filter(
    (date): date is string => typeof date === "string"
  );
  const none = `No entries are dated ${when}.`;
  if (dates.length === 0) {
    return none;
  }
  const verb = dates.length === 1 ? "entry is" : "entries are";
  return `${none} The nearest ${verb} ${dates.join(" and ")}.`;
}

function searchNotes(reply: Reply, range: DateRange): string[] {
  if (reply.total === 0) {
    return [emptyRangeNote(range, reply.nearest)];
  }
  const notes: string[] = reply.keywordOnly ? [keywordOnlyNote] : [];
  const shown = reply.entries.length;
  if (reply.belowCutoff > 0) {
    notes.push(
      shown > 0
        ? `${countEntries(reply.belowCutoff, "more ")} from this range didn't match. Leave out query to see them.`
        : `${countEntries(reply.belowCutoff)} in this range didn't match. Leave out query to see them.`
    );
  }
  if (reply.matched > shown) {
    notes.push(
      `Showing ${shown} of ${reply.matched} matches. Narrow when to see the rest.`
    );
  }
  // A search by words reads entries that have no summary or embedded text.
  if (reply.unsummarized > 0 && !reply.keywordOnly) {
    const one = reply.unsummarized === 1;
    notes.push(
      `${countEntries(reply.unsummarized)} in this range ${one ? "isn't" : "aren't"} indexed yet, so search by meaning can't see ${one ? "it" : "them"}. Dream in the sidebar adds ${one ? "it" : "them"}.`
    );
  }
  if (reply.unreadable > 0) {
    notes.push(
      `${unreadableNote(reply.unreadable, " in this range")} Leave out query to read ${reply.unreadable === 1 ? "it" : "them"}.`
    );
  }
  return notes;
}

function listNotes(reply: Reply, range: DateRange): string[] {
  if (reply.total === 0) {
    return [emptyRangeNote(range, reply.nearest)];
  }
  const shown = reply.entries.length;
  if (reply.total > shown) {
    return [
      `Showing ${shown} of ${reply.total} entries, picked evenly in date order. Add a query or narrow when to see more.`,
    ];
  }
  return [];
}

// Wraps a ranged search so the model sees which dates were used, and gets a
// plain sentence for anything the entries alone do not say.
export function shapeRangeResult(input: {
  hasQuery: boolean;
  payload: unknown;
  range: DateRange;
  today: string;
}): RangeResult {
  const { hasQuery, payload, range, today } = input;
  const reply = readReply(payload);
  const notes = hasQuery ? searchNotes(reply, range) : listNotes(reply, range);
  return {
    entries: reply.entries,
    ...(reply.total === 0 && reply.nearest !== null
      ? { nearest: reply.nearest }
      : {}),
    ...(notes.length > 0 ? { note: notes.join(" ") } : {}),
    range,
    today,
  };
}

// A search with no dates is a plain list of entries. When it comes back empty,
// the note says why, so the model does not send the user to Dream for entries
// that were summarized but matched too weakly. When Sage could only match
// words, the list comes with a note that says so.
export function shapeQueryResult(payload: unknown): unknown {
  const entries = field(payload, "entries");
  if (!Array.isArray(entries)) {
    return payload;
  }
  const reply = readReply(payload);
  if (entries.length > 0 && !reply.keywordOnly) {
    return entries;
  }
  const notes: string[] = reply.keywordOnly ? [keywordOnlyNote] : [];
  if (reply.keywordOnly && entries.length === 0) {
    notes.push("No entry holds those words.");
  }
  if (reply.belowCutoff > 0) {
    notes.push(
      `${countEntries(reply.belowCutoff)} didn't match closely enough to show. Try other words.`
    );
  }
  if (reply.unreadable > 0) {
    notes.push(unreadableNote(reply.unreadable));
  }
  return notes.length > 0 ? { entries, note: notes.join(" ") } : entries;
}
