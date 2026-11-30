// A message with fewer words than this is too short to search by itself.
// "What about her?" names no one, so the message before it is added.
const shortMessageWords = 6;

// What a recall search is given, at most. The Sage server reads about 8,000
// bytes of a query, and the embedding model reads far less than that well.
const maxRecallChars = 1000;

// The part of a recall context this file reads: the conversation the first
// model call of the turn will read, and the turn's own input.
interface RecallContext {
  messages?: unknown;
  turn: { input: unknown };
}

// What to search for when a turn starts. It is the newest user message. When
// that message is short, the user message before it comes first, so a follow-up
// such as "what about her?" still carries its subject. The result is cut to
// about 1,000 characters, keeping the end of the older message, which sits
// closest to the follow-up.
export function recallText(ctx: RecallContext): string {
  const fromMessages = userTexts(ctx.messages);
  const texts =
    fromMessages.length > 0 ? fromMessages : userTexts(ctx.turn.input);
  const newest = texts.at(-1);
  if (newest === undefined) {
    return "";
  }
  const previous = texts.at(-2);
  if (previous === undefined || wordCount(newest) >= shortMessageWords) {
    return head(newest, maxRecallChars);
  }
  const newestPart = head(newest, maxRecallChars);
  const room = maxRecallChars - newestPart.length - 1;
  if (room <= 0) {
    return newestPart;
  }
  return `${tail(previous, room)}\n${newestPart}`;
}

// The text of each user message in `input`, oldest first. Messages with no
// text, and messages from anyone else, are left out.
function userTexts(input: unknown): string[] {
  if (typeof input === "string") {
    const text = input.trim();
    return text.length > 0 ? [text] : [];
  }
  if (!Array.isArray(input)) {
    return [];
  }
  const texts: string[] = [];
  for (const item of input) {
    const text = messageText(item);
    if (text.length > 0) {
      texts.push(text);
    }
  }
  return texts;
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

function messageText(value: unknown): string {
  if (typeof value === "string") {
    return value.trim();
  }
  if (value === null || typeof value !== "object") {
    return "";
  }
  const record = value as { content?: unknown; kind?: unknown; role?: unknown };
  if (record.role !== undefined && record.role !== "user") {
    return "";
  }
  // eve keeps its own notes in the history as user-role messages of another
  // kind, such as the compaction checkpoint or "Continue.". Only kind "user"
  // holds what the user wrote.
  if (record.kind !== undefined && record.kind !== "user") {
    return "";
  }
  const { content } = record;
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
      typeof part.text === "string"
    ) {
      parts.push(part.text);
    }
  }
  return parts.join("").trim();
}
