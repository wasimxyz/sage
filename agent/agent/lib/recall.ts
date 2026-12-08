import { currentChatId } from "./ids.ts";
import { type RecallInput, recallInput } from "./memory-text.ts";
import { findWhen, instantsFromRange } from "./when.ts";

// What one chat session has been given. Sage leaves out pages and sources the
// session holds, and leaves out About you once it has come.
export interface Held {
  aboutDone: boolean;
  ids: Set<string>;
  // The last recall that Sage answered, by eve's operation id, and the records
  // it returned. eve runs a turn's recall again with the same id when a step
  // retries before eve saved what the first run returned, and then keeps only
  // what the second run returns. The ids are held already by then, so asking
  // Sage again would return nothing, and the turn would lose its records.
  last?: { operationId: string; records: RecallRecord[] };
}

// How many sessions the provider remembers.
export const maxHeldSessions = 64;

export interface HeldSessions {
  get: (sessionId: string) => Held;
  size: () => number;
}

// A memory of what each session holds, kept in this process only. It saves
// Sage from sending a record again. If the agent restarts and loses it, Sage
// sends the records again with the same text, and eve skips them. When there
// are more sessions than `max`, the one used least recently is dropped.
export function heldSessions(max: number = maxHeldSessions): HeldSessions {
  const sessions = new Map<string, Held>();
  return {
    get(sessionId) {
      const found = sessions.get(sessionId);
      const held = found ?? { aboutDone: false, ids: new Set<string>() };
      // A Map keeps its keys in the order they were added, so adding the key
      // again makes this session the newest.
      sessions.delete(sessionId);
      sessions.set(sessionId, held);
      for (const oldest of sessions.keys()) {
        if (sessions.size <= max) {
          break;
        }
        sessions.delete(oldest);
      }
      return held;
    },
    size() {
      return sessions.size;
    },
  };
}

// What the Chat agent asks Sage for on each turn. `/memory/recall` is the
// route, and `docs/security/agent-server.md` describes the body.
export interface RecallBody {
  chatFrom?: string;
  chatTo?: string;
  excludeChat?: number;
  from?: string;
  known: string[];
  latest: string;
  texts: string[];
  to?: string;
  wantAbout: boolean;
}

interface RequestOptions {
  // The saved chat the turn belongs to, which is left out of the sources, or
  // null for a chat that has not saved yet.
  chatId: number | null;
  held: Held;
  input: RecallInput;
  today: string;
}

// The body of a recall request. When the newest message names a time, such as
// "last week", Sage keeps the entries and chats to it: days for entries, and
// the instants those days start and end at on this Mac's clock for chats.
export function recallRequestBody(options: RequestOptions): RecallBody {
  const { chatId, held, input, today } = options;
  const when = findWhen(input.latest, today);
  return {
    ...(when === null
      ? {}
      : {
          ...instantsToChat(when),
          from: when.from,
          to: when.to,
        }),
    ...(chatId === null ? {} : { excludeChat: chatId }),
    known: [...held.ids],
    latest: input.latest,
    texts: input.texts,
    wantAbout: !held.aboutDone,
  };
}

function instantsToChat(range: { from: string; to: string }): {
  chatFrom: string;
  chatTo: string;
} {
  const instants = instantsFromRange(range);
  return { chatFrom: instants.from, chatTo: instants.to };
}

// One record eve recalls. The id is stable, so a record that comes again with
// the same text is skipped and one with new text takes the old one's place.
export interface RecallRecord {
  content: string;
  id: string;
}

export const aboutYouId = "about-you";

const sourceIdPattern = /^(?:entry|chat)-[1-9]\d{0,15}$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function aboutRecord(payload: Record<string, unknown>): RecallRecord | null {
  const text = textOf(payload.about);
  return text.length === 0
    ? null
    : {
        content: `About you, what the user chose to tell Sage ("I" means the user):\n${text}`,
        id: aboutYouId,
      };
}

function topicRecord(item: unknown): RecallRecord | null {
  if (!isRecord(item)) {
    return null;
  }
  const { id } = item;
  const name = textOf(item.name);
  const page = textOf(item.pageText);
  if (
    typeof id !== "number" ||
    !Number.isSafeInteger(id) ||
    id < 1 ||
    name.length === 0 ||
    page.length === 0
  ) {
    return null;
  }
  return {
    content: `Page for ${name}, the user's own sentences from their journal ("I" means the user):\n${page}`,
    id: `topic-${id}`,
  };
}

// "Journal entry entry-12, 2026-10-03, Title (not the whole entry, ...): text"
// and "Earlier chat chat-4, Title (not the whole chat, ...): text". The text is
// the source's summary, or the start of its text when it has none, and never
// the passage that matched, so the record reads the same from one query to the
// next. The note sits beside the text because the rule in
// `instructions/memory.ts` alone didn't stop a small model from quoting a
// summary as the user's words.
function sourceRecord(item: unknown): RecallRecord | null {
  if (!isRecord(item) || typeof item.id !== "string") {
    return null;
  }
  const { id } = item;
  if (!sourceIdPattern.test(id)) {
    return null;
  }
  const title = textOf(item.title);
  const text = textOf(item.text);
  const date = textOf(item.date);
  const entry = id.startsWith("entry-");
  const label = entry
    ? `Journal entry ${id}${date.length > 0 ? `, ${date}` : ""}`
    : `Earlier chat ${id}`;
  const head = title.length > 0 ? `${label}, ${title}` : label;
  if (text.length === 0) {
    return { content: head, id };
  }
  const note = entry
    ? "not the whole entry, so open it with get_journal_entry before you quote it or rely on a detail"
    : "not the whole chat, so open it with get_chat before you quote it or rely on a detail";
  return { content: `${head} (${note}): ${text}`, id };
}

// The records for what Sage answered, leaving out any the session holds. What
// it returns, the session now holds: its ids go into `held`, and About you
// marks it done. Returns an empty list when nothing is new, or when the answer
// is not one.
export function recallRecords(payload: unknown, held: Held): RecallRecord[] {
  if (!isRecord(payload)) {
    return [];
  }
  const records: RecallRecord[] = [];
  const about = aboutRecord(payload);
  if (about !== null && !held.aboutDone) {
    records.push(about);
  }
  const topics = Array.isArray(payload.topics) ? payload.topics : [];
  const sources = Array.isArray(payload.sources) ? payload.sources : [];
  for (const item of topics) {
    const record = topicRecord(item);
    if (record !== null) {
      records.push(record);
    }
  }
  for (const item of sources) {
    const record = sourceRecord(item);
    if (record !== null) {
      records.push(record);
    }
  }
  const seen = new Set<string>();
  const fresh: RecallRecord[] = [];
  for (const record of records) {
    if (seen.has(record.id) || held.ids.has(record.id)) {
      continue;
    }
    seen.add(record.id);
    fresh.push(record);
  }
  for (const record of fresh) {
    if (record.id === aboutYouId) {
      held.aboutDone = true;
    }
    held.ids.add(record.id);
  }
  return fresh;
}

export interface TopicHit {
  kind: "topic";
  name: string;
  page: string;
  topic: string;
}

// The tool's answer: one hit for each topic Sage found, best first. A result
// that is not a topic with a name and an id is left out.
export function topicHits(payload: unknown): TopicHit[] {
  if (
    payload === null ||
    typeof payload !== "object" ||
    !("results" in payload) ||
    !Array.isArray(payload.results)
  ) {
    return [];
  }
  const hits: TopicHit[] = [];
  for (const item of payload.results) {
    if (
      item !== null &&
      typeof item === "object" &&
      "topicId" in item &&
      "name" in item &&
      "pageText" in item &&
      typeof item.topicId === "number" &&
      typeof item.name === "string" &&
      typeof item.pageText === "string"
    ) {
      hits.push({
        kind: "topic",
        name: item.name,
        page: item.pageText,
        topic: `topic-${item.topicId}`,
      });
    }
  }
  return hits;
}

// What a recall handler reads from eve: the conversation the first model call
// will read, the turn's own input, the operation id, which is the same each
// time eve runs this turn's recall, and the session, which names the chat.
export interface RecallTurnContext {
  messages?: unknown;
  operationId: string;
  session: {
    auth: { current?: { attributes?: Record<string, unknown> } | null };
    id: string;
  };
  turn: { input: unknown };
}

// What a recall needs from outside, so a test can stand in for each.
export interface RecallDeps {
  enabled: () => Promise<boolean>;
  fetchRecall: (body: string) => Promise<Response>;
  held: HeldSessions;
  today: () => string;
}

// The records to add before a turn, or null when there is nothing new. A recall
// that throws fails the turn, so every failure here is null, which keeps what
// earlier turns recalled: a memory that is off, a message with no words, a
// Sage that is locked or not running, and an answer that is not one. The same
// turn's recall run again returns what the first run returned, as `Held.last`
// explains. A run that failed returned nothing, so the next run asks again.
export async function recallForTurn(
  ctx: RecallTurnContext,
  deps: RecallDeps
): Promise<{ messages: RecallRecord[] } | null> {
  try {
    if (!(await deps.enabled())) {
      return null;
    }
    const input = recallInput(ctx);
    if (input === null) {
      return null;
    }
    const session = deps.held.get(ctx.session.id);
    if (session.last?.operationId === ctx.operationId) {
      const { records } = session.last;
      return records.length === 0 ? null : { messages: records };
    }
    const response = await deps.fetchRecall(
      JSON.stringify(
        recallRequestBody({
          chatId: currentChatId(ctx),
          held: session,
          input,
          today: deps.today(),
        })
      )
    );
    if (!response.ok) {
      return null;
    }
    const records = recallRecords(await response.json(), session);
    session.last = { operationId: ctx.operationId, records };
    return records.length === 0 ? null : { messages: records };
  } catch {
    return null;
  }
}
