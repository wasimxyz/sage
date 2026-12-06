import type { TopicKind, TopicSaveInput } from "@/bridge";

// These mirror the limits in `src/journal.zig` and `src/topics.zig`. The
// native side checks them again, so a stale copy here only changes what the
// screen lets you try.
export const maxLineBytes = 600;
export const maxNoteBytes = 16 * 1024;
export const maxNameBytes = 80;
export const maxOtherNames = 12;

const whitespacePattern = /\s+/gu;
const lineBreakPattern = /\r\n|\r|\n/u;
const encoder = new TextEncoder();

function byteLength(text: string): number {
  return encoder.encode(text).length;
}

/** Runs of spaces and line breaks become one space, as the native side does. */
export function collapseText(text: string): string {
  return text.replace(whitespacePattern, " ").trim();
}

export type TextProblem = "empty" | "too-long";

/** Why a line cannot be saved, or null when it can. */
export function lineProblem(text: string): TextProblem | null {
  const clean = collapseText(text);
  if (clean.length === 0) {
    return "empty";
  }
  return byteLength(clean) > maxLineBytes ? "too-long" : null;
}

/** Why a topic name cannot be saved, or null when it can. */
export function nameProblem(text: string): TextProblem | null {
  const clean = collapseText(text);
  if (clean.length === 0) {
    return "empty";
  }
  return byteLength(clean) > maxNameBytes ? "too-long" : null;
}

/** A note may be empty, which deletes it. */
export function noteIsTooLong(text: string): boolean {
  return byteLength(text.trim()) > maxNoteBytes;
}

/** A new line of yours. Null when the text is empty or too long. */
export function addLinePayload(
  topicId: number,
  text: string
): TopicSaveInput | null {
  if (lineProblem(text) !== null) {
    return null;
  }
  return { addLines: [collapseText(text)], id: topicId };
}

/**
 * New wording for a line. Editing pins the line, so Dream keeps your words.
 * Null when the text is empty, too long, or the same as it was.
 */
export function editLinePayload(
  topicId: number,
  line: { id: number; text: string },
  text: string
): TopicSaveInput | null {
  if (lineProblem(text) !== null) {
    return null;
  }
  const next = collapseText(text);
  if (next === collapseText(line.text)) {
    return null;
  }
  return { id: topicId, lineEdits: [{ id: line.id, text: next }] };
}

/**
 * Hides a Dream line. A line you wrote is deleted instead, because there is
 * no Dream wording to keep it from coming back.
 */
export function hideLinePayload(
  topicId: number,
  lineId: number
): TopicSaveInput {
  return { hideLines: [lineId], id: topicId };
}

export function showLinePayload(
  topicId: number,
  lineId: number
): TopicSaveInput {
  return { id: topicId, showLines: [lineId] };
}

/**
 * Pins a Dream line. On About you this adds a suggestion, so Chat reads it.
 * The words stay as they are.
 */
export function pinLinePayload(
  topicId: number,
  lineId: number
): TopicSaveInput {
  return { id: topicId, pinLines: [lineId] };
}

/**
 * Unpins a Dream line. On About you the line goes back to the suggestions, and
 * Chat stops reading it. A line you edited gets Dream's sentence back.
 */
export function unpinLinePayload(
  topicId: number,
  lineId: number
): TopicSaveInput {
  return { id: topicId, unpinLines: [lineId] };
}

/** The whole note. Empty text deletes it. Null when it is too long. */
export function notePayload(
  topicId: number,
  note: string
): TopicSaveInput | null {
  if (noteIsTooLong(note)) {
    return null;
  }
  return { id: topicId, note: note.trim() };
}

/** Pins a topic so it keeps a page, or unpins it so mentions decide again. */
export function pinPayload(topicId: number, pinned: boolean): TopicSaveInput {
  return { id: topicId, pinned };
}

/** Shows a hidden topic again. */
export function showTopicPayload(topicId: number): TopicSaveInput {
  return { hidden: false, id: topicId };
}

/**
 * A new name. Null when it is empty, too long, or the same as the current
 * one. A new case or spacing counts as a change.
 */
export function renamePayload(
  topicId: number,
  currentName: string,
  name: string
): TopicSaveInput | null {
  if (nameProblem(name) !== null) {
    return null;
  }
  const next = collapseText(name);
  if (next === collapseText(currentName)) {
    return null;
  }
  return { id: topicId, name: next };
}

/**
 * One other name to a line. Empty lines go, a name that repeats an earlier
 * one or the topic's own name goes (ignoring case), and a name over the byte
 * limit stays so `otherNamesProblem` can say so.
 */
export function parseOtherNames(text: string, name: string): string[] {
  const seen = new Set([collapseText(name).toLowerCase()]);
  const names: string[] = [];
  for (const piece of text.split(lineBreakPattern)) {
    const clean = collapseText(piece);
    const key = clean.toLowerCase();
    if (clean.length === 0 || seen.has(key)) {
      continue;
    }
    seen.add(key);
    names.push(clean);
  }
  return names;
}

export type OtherNamesProblem = "too-long" | "too-many";

export function otherNamesProblem(
  names: readonly string[]
): OtherNamesProblem | null {
  if (names.length > maxOtherNames) {
    return "too-many";
  }
  return names.some((name) => byteLength(name) > maxNameBytes)
    ? "too-long"
    : null;
}

/**
 * The whole list of other names. Null when the list has a problem or is the
 * list the topic already has.
 */
export function otherNamesPayload(
  topicId: number,
  current: readonly string[],
  names: readonly string[]
): TopicSaveInput | null {
  if (otherNamesProblem(names) !== null) {
    return null;
  }
  const same =
    names.length === current.length &&
    names.every((name, index) => name === current[index]);
  return same ? null : { id: topicId, otherNames: [...names] };
}

/** The other names as the text field shows them, one to a line. */
export function otherNamesText(names: readonly string[]): string {
  return names.join("\n");
}

/** A topic of yours. It is pinned, so it has a page from the start. */
export function newTopicPayload(
  name: string,
  kind: TopicKind
): TopicSaveInput | null {
  if (nameProblem(name) !== null) {
    return null;
  }
  return { kind, name: collapseText(name) };
}
