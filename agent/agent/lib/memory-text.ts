// A message with fewer words than this is too short to search by itself.
// "What about her?" names no one, so the messages before it come along.
const shortMessageWords = 6;

// The most of the newest user message that recall sends. Sage reads about
// 2,000 bytes of it to find what is close in meaning, and the request has a
// limit of its own, so a pasted page does not make it too large to send.
const maxLatestChars = 4000;

// The most of an earlier message, or of Sage's last reply, that recall sends.
// They only name who the newest message is about.
const maxContextChars = 1000;

// The part of a recall context this file reads: the conversation the first
// model call of the turn will read, and the turn's own input.
interface RecallContext {
  messages?: unknown;
  turn: { input: unknown };
}

// What a turn asks Sage to recall.
export interface RecallInput {
  // The newest user message, which Sage searches the journal for.
  latest: string;
  // The text names are matched in, oldest first. It is the newest message
  // alone, or, when that is short, the user message before it and Sage's last
  // reply as well, so a follow-up such as "what about her?" still carries its
  // subject. Each earlier one is cut to its end, which sits closest to the
  // newest. Eve's own notes in the history, such as the summary line a
  // compaction leaves, are never added.
  texts: string[];
}

interface Turn {
  role: "assistant" | "user";
  text: string;
}

export function recallInput(ctx: RecallContext): RecallInput | null {
  const fromMessages = turnsOf(ctx.messages);
  const turns = fromMessages.some((turn) => turn.role === "user")
    ? fromMessages
    : turnsOf(ctx.turn.input);
  const newestAt = lastIndexOfRole(turns, "user", turns.length);
  const newest = turns[newestAt];
  if (newest === undefined) {
    return null;
  }
  const latest = head(newest.text, maxLatestChars);
  if (wordCount(latest) >= shortMessageWords) {
    return { latest, texts: [latest] };
  }
  const previous = turns[lastIndexOfRole(turns, "user", newestAt)];
  const reply = turns[lastIndexOfRole(turns, "assistant", newestAt)];
  const texts: string[] = [];
  // Conversation order: the user's earlier message, then Sage's reply to it.
  for (const turn of [previous, reply]) {
    if (turn !== undefined) {
      texts.push(tail(turn.text, maxContextChars));
    }
  }
  texts.push(latest);
  return { latest, texts };
}

// The place of the last turn with `role` before `end`, or -1.
function lastIndexOfRole(
  turns: Turn[],
  role: Turn["role"],
  end: number
): number {
  for (let at = end - 1; at >= 0; at -= 1) {
    if (turns[at]?.role === role) {
      return at;
    }
  }
  return -1;
}

// The user messages and Sage's replies in `input`, oldest first. A message
// with no text, and one from anyone else, is left out.
function turnsOf(input: unknown): Turn[] {
  if (typeof input === "string") {
    const text = input.trim();
    return text.length > 0 ? [{ role: "user", text }] : [];
  }
  if (!Array.isArray(input)) {
    return [];
  }
  const turns: Turn[] = [];
  for (const item of input) {
    const turn = turnOf(item);
    if (turn !== null) {
      turns.push(turn);
    }
  }
  return turns;
}

function wordCount(text: string): number {
  return text.split(whitespacePattern).filter((word) => word.length > 0).length;
}

const whitespacePattern = /\s+/u;

// The first `max` characters of `text`, never ending inside a surrogate pair.
function head(text: string, max: number): string {
  if (text.length <= max) {
    return text;
  }
  let end = max;
  if (isHighSurrogate(text.charCodeAt(end - 1))) {
    end -= 1;
  }
  return text.slice(0, end).trimEnd();
}

// The last `max` characters of `text`, never starting inside a surrogate pair.
function tail(text: string, max: number): string {
  if (text.length <= max) {
    return text;
  }
  let start = text.length - max;
  if (isLowSurrogate(text.charCodeAt(start))) {
    start += 1;
  }
  return text.slice(start).trimStart();
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd8_00 && code <= 0xdb_ff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc_00 && code <= 0xdf_ff;
}

function turnOf(value: unknown): Turn | null {
  if (typeof value === "string") {
    const text = value.trim();
    return text.length > 0 ? { role: "user", text } : null;
  }
  if (value === null || typeof value !== "object") {
    return null;
  }
  const record = value as { content?: unknown; kind?: unknown; role?: unknown };
  if (record.role === "assistant") {
    const text = partsText(record.content, true);
    return text.length > 0 ? { role: "assistant", text } : null;
  }
  if (record.role !== undefined && record.role !== "user") {
    return null;
  }
  // eve keeps its own notes in the history as user-role messages of another
  // kind, such as the compaction checkpoint or "Continue.". Only kind "user"
  // holds what the user wrote.
  if (record.kind !== undefined && record.kind !== "user") {
    return null;
  }
  const text = partsText(record.content, false);
  return text.length > 0 ? { role: "user", text } : null;
}

// The text of a message's content. A reply also holds reasoning and tool
// calls, which are not what Sage said, so only its text parts count.
function partsText(content: unknown, onlyTextParts: boolean): string {
  if (typeof content === "string") {
    return content.trim();
  }
  if (!Array.isArray(content)) {
    return "";
  }
  const parts: string[] = [];
  for (const part of content) {
    if (typeof part === "string") {
      parts.push(part);
      continue;
    }
    if (
      part !== null &&
      typeof part === "object" &&
      "text" in part &&
      typeof part.text === "string" &&
      (!(onlyTextParts && "type" in part) || part.type === "text")
    ) {
      parts.push(part.text);
    }
  }
  return parts.join("").trim();
}
