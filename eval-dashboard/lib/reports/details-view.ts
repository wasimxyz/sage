import { formatMs } from "./format.ts";
import { itemKey } from "./item-view.ts";
import type {
  DetailsItem,
  JudgeCall,
  ReportDetails,
  ReportTurn,
  TimelineEntry,
  ToolCallView,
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

/** The parts the Thinking section shows: reasoning, and the narration written before a tool call. The runner's own tests read a turn's thinking with it. */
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

// --- what Sage did -----------------------------------------------------------

export type SageStepKind = "narration" | "reply" | "thinking" | "tool";

/** What a tool call looked like: its arguments, the first line of its result, and how it ended. */
export interface SageToolStep {
  /** The arguments as `key: value` pairs. Empty when the report has none. */
  args: string;
  name: string;
  /** How the call ended: `completed`, or what went wrong. */
  outcome: string;
  /** The first line of the result. Empty when the report has none. */
  result: string;
}

/** One step of a turn, in the order it started. A time is null when only the report, not the details file, was read. */
export interface SageStep {
  /** When the step started, in ms from the turn's first event. */
  atMs: number | null;
  durationMs: number | null;
  kind: SageStepKind;
  /** The words of a thinking, narration, or reply step. */
  text?: string;
  tool?: SageToolStep;
}

export interface TokenTotals {
  cacheRead: number;
  cacheWrite: number;
  input: number;
  output: number;
}

export interface WhatSageDid {
  steps: SageStep[];
  /** Summed from the model's usage events. Missing when the details file has none. */
  tokens?: TokenTotals;
}

const maxArgLength = 80;
const maxResultLength = 160;
const lineBreakPattern = /\r?\n/u;

function clip(text: string, length: number): string {
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}

/** The arguments of a tool call as `key: value` pairs, long values cut. */
export function toolArgsText(input: unknown): string {
  if (input === undefined || input === null) {
    return "";
  }
  if (typeof input !== "object" || Array.isArray(input)) {
    return clip(
      typeof input === "string" ? input : JSON.stringify(input),
      maxArgLength
    );
  }
  return Object.entries(input as Record<string, unknown>)
    .map(([key, value]) => {
      const text =
        typeof value === "string"
          ? `"${value}"`
          : (JSON.stringify(value) as string | undefined);
      return `${key}: ${clip(text ?? "", maxArgLength)}`;
    })
    .join(", ");
}

/** The first line of a tool's result. A result that is not text reads as its JSON. */
export function toolResultFirstLine(output: unknown): string {
  if (output === undefined || output === null) {
    return "";
  }
  const text = typeof output === "string" ? output : JSON.stringify(output);
  const line = text
    .split(lineBreakPattern)
    .find((part) => part.trim().length > 0);
  return clip(line?.trim() ?? "", maxResultLength);
}

function toolStepOf(
  name: string,
  outcome: string,
  call: ToolCallView | undefined
): SageToolStep {
  return {
    args: toolArgsText(call?.input),
    name,
    outcome: call?.status ?? outcome,
    result: toolResultFirstLine(call?.output),
  };
}

/** The tool names a turn called, in order, with a tool call from the report matched to each by name. */
function takeToolCall(
  pool: ToolCallView[],
  name: string
): ToolCallView | undefined {
  const index = pool.findIndex((call) => call.name === name);
  return index === -1 ? undefined : pool.splice(index, 1)[0];
}

function stepsFromReport(turn: Pick<ReportTurn, "toolCalls">): SageStep[] {
  return turn.toolCalls.map((call) => ({
    atMs: null,
    durationMs: null,
    kind: "tool",
    tool: toolStepOf(call.name, call.status, call),
  }));
}

/** Token counts summed over the timeline's usage events. Missing when there are none. */
export function tokenTotals(
  timeline: readonly TimelineEntry[]
): TokenTotals | undefined {
  const usage = timeline.filter((entry) => entry.type === "usage.recorded");
  if (usage.length === 0) {
    return;
  }
  const sum = (pick: (entry: TimelineEntry) => number | undefined) =>
    usage.reduce((total, entry) => total + (pick(entry) ?? 0), 0);
  return {
    cacheRead: sum((entry) => entry.cacheReadTokens),
    cacheWrite: sum((entry) => entry.cacheWriteTokens),
    input: sum((entry) => entry.inputTokens),
    output: sum((entry) => entry.outputTokens),
  };
}

/**
 * The steps of one turn for "What Sage did": each stretch of thinking with how
 * long it took, the words written before a tool call, each tool call with its
 * arguments, the first line of its result and its time, and the reply. The
 * details file gives the order and the times. Without one, or with a timeline
 * that has nothing in it, the steps are the report's tool calls with no times.
 * Token counts are summed from the timeline.
 */
export function whatSageDid(
  details: Pick<TurnDetailsView, "parts" | "timeline"> | undefined,
  turn: Pick<ReportTurn, "text" | "toolCalls">
): WhatSageDid {
  if (details === undefined || details.timeline.length === 0) {
    return { steps: stepsFromReport(turn) };
  }
  const build: StepBuild = {
    open: new Map(),
    partsById: new Map(details.parts.map((part) => [part.partId, part])),
    pool: [...turn.toolCalls],
    starts: new Map(),
    steps: [],
    turnText: turn.text,
  };
  for (const entry of details.timeline) {
    applyEntry(build, entry);
  }
  return {
    steps: build.steps.sort((a, b) => (a.atMs ?? 0) - (b.atMs ?? 0)),
    tokens: tokenTotals(details.timeline),
  };
}

/** What `whatSageDid` keeps while it walks a timeline. */
interface StepBuild {
  /** Tool steps whose call has not settled, by call id. */
  open: Map<string, SageStep>;
  partsById: Map<string, TurnPart>;
  /** The report's tool calls not yet matched to a step. */
  pool: ToolCallView[];
  /** The first event of each content part, by part id. */
  starts: Map<string, TimelineEntry>;
  steps: SageStep[];
  turnText: string;
}

function applyEntry(build: StepBuild, entry: TimelineEntry): void {
  if (entry.type === "content.delta" && entry.partId !== undefined) {
    if (!build.starts.has(entry.partId)) {
      build.starts.set(entry.partId, entry);
    }
  } else if (entry.type === "content.completed" && entry.partId !== undefined) {
    finishContent(build, entry, entry.partId);
  } else if (entry.type === "call.requested" && entry.callId !== undefined) {
    startCall(build, entry, entry.callId);
  } else if (entry.type === "call.settled" && entry.callId !== undefined) {
    settleCall(build, entry, entry.callId);
  }
}

function finishContent(
  build: StepBuild,
  entry: TimelineEntry,
  partId: string
): void {
  const part = build.partsById.get(partId);
  const start = build.starts.get(partId);
  const kind = contentKindOf(
    entry.kind ?? part?.kind,
    entry.phase ?? part?.phase
  );
  build.steps.push({
    atMs: start?.atMs ?? entry.atMs,
    durationMs: start === undefined ? null : entry.atMs - start.atMs,
    kind,
    // The reply's own words live in the report when the file holds them by reference.
    text: part?.text ?? (kind === "reply" ? build.turnText : undefined),
  });
}

function startCall(
  build: StepBuild,
  entry: TimelineEntry,
  callId: string
): void {
  const name = entry.name ?? "tool";
  const step: SageStep = {
    atMs: entry.atMs,
    durationMs: null,
    kind: "tool",
    tool: toolStepOf(name, "completed", takeToolCall(build.pool, name)),
  };
  build.open.set(callId, step);
  build.steps.push(step);
}

function settleCall(
  build: StepBuild,
  entry: TimelineEntry,
  callId: string
): void {
  const step = build.open.get(callId);
  if (step === undefined) {
    return;
  }
  step.durationMs = entry.atMs - (step.atMs ?? entry.atMs);
  if (step.tool?.outcome === "completed" && entry.outcome !== undefined) {
    step.tool.outcome = entry.outcome;
  }
}

function contentKindOf(
  kind: string | undefined,
  phase: string | undefined
): SageStepKind {
  if (kind === "reasoning") {
    return "thinking";
  }
  return phase === "narration" ? "narration" : "reply";
}
