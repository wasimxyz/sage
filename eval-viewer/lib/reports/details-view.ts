import { formatMs } from "./format.ts";
import { itemKey } from "./item-view.ts";
import type {
  DetailsItem,
  JudgeCall,
  ReportDetails,
  TimelineEntry,
  TurnPart,
} from "./sweep-types.ts";

/**
 * What a details file holds for one turn: its parts, its timeline, and the
 * calls about it. `promptParts` is the file's, so a call's prompt can be read.
 */
export interface TurnDetailsView {
  calls: JudgeCall[];
  parts: TurnPart[];
  promptParts: Record<string, string>;
  timeline: TimelineEntry[];
}

/** The index in the transcript row's `turns` of a report turn. The report numbers its turns from 1. */
export function turnIndexOf(turn: { position: number }): number {
  return turn.position - 1;
}

/** The calls named by these ids, in order. An id the file does not hold is left out. */
export function callsNamed(
  details: ReportDetails,
  ids: readonly string[]
): JudgeCall[] {
  return ids.flatMap((id) =>
    Object.hasOwn(details.calls, id) ? [details.calls[id]] : []
  );
}

/** The item's entry in the file, or undefined when the file holds none for it. */
export function detailsItemOf(
  details: ReportDetails,
  item: { itemId: string; repeat: number }
): DetailsItem | undefined {
  const key = itemKey(item);
  return Object.hasOwn(details.items, key) ? details.items[key] : undefined;
}

/** The calls about the whole item, such as a conversation grade or a Dream source grade. */
export function itemCallsOf(
  details: ReportDetails,
  item: { itemId: string; repeat: number }
): JudgeCall[] {
  const found = detailsItemOf(details, item);
  return found === undefined ? [] : callsNamed(details, found.calls);
}

/**
 * What the file holds for one turn of an item. A turn the file holds nothing
 * for has empty lists, so a page can show its sections either way.
 */
export function detailsOfTurn(
  details: ReportDetails,
  item: { itemId: string; repeat: number },
  turn: { position: number }
): TurnDetailsView {
  const found = detailsItemOf(details, item);
  const key = String(turnIndexOf(turn));
  const row =
    found !== undefined && Object.hasOwn(found.turns, key)
      ? found.turns[key]
      : undefined;
  return {
    calls: callsNamed(details, row?.calls ?? []),
    parts: row?.parts ?? [],
    promptParts: details.promptParts,
    timeline: row?.timeline ?? [],
  };
}

/** The text of a prompt part by its hash, or null when the file does not hold it. */
export function promptTextOf(
  hash: string,
  promptParts: Record<string, string>
): string | null {
  return Object.hasOwn(promptParts, hash) ? promptParts[hash] : null;
}

/** The parts the Thinking section shows: reasoning, and the narration written before a tool call. */
export function thinkingPartsOf(parts: readonly TurnPart[]): TurnPart[] {
  return parts.filter(
    (part) => part.kind === "reasoning" || part.phase === "narration"
  );
}

/** The tool's name for each call id, from the `call.requested` entries of a timeline. */
export function toolNamesOf(
  timeline: readonly TimelineEntry[]
): Map<string, string> {
  const names = new Map<string, string>();
  for (const entry of timeline) {
    if (
      entry.type === "call.requested" &&
      entry.callId !== undefined &&
      entry.name !== undefined
    ) {
      names.set(entry.callId, entry.name);
    }
  }
  return names;
}

/** What a part is called in a timeline line: reasoning, narration, or the reply's text. */
function partNameOf(
  kind: string | undefined,
  phase: string | undefined
): string {
  if (kind === "reasoning") {
    return "reasoning";
  }
  if (phase === "narration") {
    return "narration";
  }
  if (kind === "text") {
    return "reply text";
  }
  return kind ?? "part";
}

/** One timeline entry as a line, without its time. Tool names come from `toolNames`. */
export function timelineLineOf(
  entry: TimelineEntry,
  toolNames: ReadonlyMap<string, string>
): string {
  switch (entry.type) {
    case "model.started":
      return joined(["Model started", entry.modelId, retryOf(entry.attempt)]);
    case "model.retried":
      return joined(["Model retried", retryOf(entry.attempt)]);
    case "model.settled":
      return joined(["Model finished", entry.finishReason, entry.outcome]);
    case "call.requested":
      return joined(["Tool called", entry.name]);
    case "call.settled":
      return joined([
        "Tool finished",
        entry.callId === undefined ? undefined : toolNames.get(entry.callId),
        entry.outcome,
      ]);
    case "usage.recorded":
      return joined([
        "Tokens",
        countOf(entry.inputTokens, "in"),
        countOf(entry.outputTokens, "out"),
        countOf(entry.cacheReadTokens, "cache read"),
        countOf(entry.cacheWriteTokens, "cache write"),
      ]);
    case "content.delta":
      return `Started writing ${partNameOf(entry.kind, entry.phase)}`;
    case "content.completed":
      return `Finished writing ${partNameOf(entry.kind, entry.phase)}`;
    default:
      return entry.type;
  }
}

/** A timeline entry's time and its line, for the Steps list. */
export function timelineRowOf(
  entry: TimelineEntry,
  toolNames: ReadonlyMap<string, string>
): { line: string; time: string } {
  return {
    line: timelineLineOf(entry, toolNames),
    time: formatMs(entry.atMs),
  };
}

/** A retry's try number, from the attempt that counts from 0. The first try has none. */
function retryOf(attempt: number | undefined): string | undefined {
  return attempt === undefined || attempt === 0
    ? undefined
    : `try ${attempt + 1}`;
}

function countOf(count: number | undefined, label: string): string | undefined {
  return count === undefined ? undefined : `${count} ${label}`;
}

/** The present parts of a line, joined with a middle dot. */
function joined(parts: readonly (string | undefined)[]): string {
  return parts.filter((part): part is string => part !== undefined).join(" · ");
}
