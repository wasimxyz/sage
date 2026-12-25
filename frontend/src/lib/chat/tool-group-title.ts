import type { EveToolPart } from "eve/client";

import {
  type AssistantRun,
  toolRunParts,
  toolRunsThinking,
} from "./assistant-runs.ts";
import { journalSearchQuery, searchLabel } from "./journal-tool-output.ts";
import {
  readChatToolName,
  readEntryToolName,
  searchChatsToolName,
  searchJournalToolName,
  searchMemoriesToolName,
  toolPartName,
  toolPartRunning,
} from "./tool-part.ts";

export interface ToolGroupTitle {
  /**
   * `running` while a call has not ended, then `cancelled` when you stopped
   * a call, and `completed` otherwise.
   */
  state: "cancelled" | "completed" | "running";
  title: string;
}

interface ToolTally {
  /** One key per call, or per thing read, so a second read of it counts once. */
  keys: Set<string>;
  /** A call that is still running or that you stopped. */
  unfinished: boolean;
}

function isRead(name: string): boolean {
  return name === readEntryToolName || name === readChatToolName;
}

/** The id an entry read names. A long entry takes a read for each part. */
function entryReadId(part: EveToolPart): string | null {
  const { input } = part;
  return toolPartName(part) === readEntryToolName &&
    typeof input === "object" &&
    input !== null &&
    "id" in input
    ? String(input.id)
    : null;
}

function readKey(part: EveToolPart): string {
  return (
    entryReadId(part) ??
    (part.input === undefined ? part.callId : JSON.stringify(part.input))
  );
}

/** How many entries or chats a run of reads names, each counted once. */
export function readCount(parts: readonly EveToolPart[]): number {
  return new Set(parts.map(readKey)).size;
}

function readPhrase(name: string, count: number, unfinished: boolean): string {
  const verb = unfinished ? "reading" : "read";
  if (name === readEntryToolName) {
    return `${verb} ${count === 1 ? "1 entry" : `${count} entries`}`;
  }
  return `${verb} ${count === 1 ? "1 past chat" : `${count} past chats`}`;
}

function callPhrase(name: string, unfinished: boolean): string {
  if (name === searchJournalToolName) {
    return unfinished ? "searching journal" : "searched journal";
  }
  if (name === searchChatsToolName) {
    return unfinished ? "searching chats" : "searched chats";
  }
  if (name === searchMemoriesToolName) {
    return unfinished ? "searching memories" : "searched memories";
  }
  return unfinished ? `using ${name}` : `used ${name}`;
}

function phrase(name: string, { keys, unfinished }: ToolTally): string {
  if (isRead(name)) {
    return readPhrase(name, keys.size, unfinished);
  }
  const base = callPhrase(name, unfinished);
  return keys.size === 1 ? base : `${base} ${keys.size} times`;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The title of a finished group of tool calls: one phrase per tool, in the
 * order the tools were first called, such as "Searched journal, read 3
 * entries". A tool with a call you stopped reads as "reading 3 entries". A
 * failed call counts like any other, so the title shows no failures: the
 * call's own row in the group does.
 */
export function toolGroupTitle(parts: readonly EveToolPart[]): ToolGroupTitle {
  const tallies = new Map<string, ToolTally>();
  let running = false;
  let stopped = false;

  for (const part of parts) {
    const name = toolPartName(part);
    const partRunning = toolPartRunning(part);
    const partStopped = part.state === "cancelled" || part.state === "rejected";
    running ||= partRunning;
    stopped ||= partStopped;
    let tally = tallies.get(name);
    if (tally === undefined) {
      tally = { keys: new Set(), unfinished: false };
      tallies.set(name, tally);
    }
    tally.keys.add(isRead(name) ? readKey(part) : part.callId);
    tally.unfinished ||= partRunning || partStopped;
  }

  const phrases = [...tallies].map(([name, tally]) => phrase(name, tally));
  const title = capitalize(phrases.join(", "));

  if (running) {
    return { state: "running", title: `${title}…` };
  }
  return { state: stopped ? "cancelled" : "completed", title };
}

/** What one tool row says: one call, or one run of reads. */
function toolRowLabel(parts: readonly EveToolPart[]): string {
  const [first] = parts;
  const name = toolPartName(first);
  const running = parts.some(toolPartRunning);
  if (name === searchJournalToolName || name === searchChatsToolName) {
    const place = name === searchJournalToolName ? "journal" : "chats";
    return searchLabel(place, journalSearchQuery(first.input), running);
  }
  const keys = new Set(
    parts.map((part) => (isRead(name) ? readKey(part) : part.callId))
  );
  const label = capitalize(phrase(name, { keys, unfinished: running }));
  return running ? `${label}…` : label;
}

/**
 * The title of a group while its reply still adds to it: what the model does
 * now. That is "Thinking…" while the group's last thinking streams, and
 * otherwise what its last tool row says, such as Searching journal for
 * “sad”….
 */
export function liveToolGroupTitle(runs: readonly AssistantRun[]): string {
  if (!toolRunsThinking(runs)) {
    for (let index = runs.length - 1; index >= 0; index -= 1) {
      const parts = toolRunParts([runs[index]]);
      if (parts.length > 0) {
        return toolRowLabel(parts);
      }
    }
  }
  return "Thinking…";
}
