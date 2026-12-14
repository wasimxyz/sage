/**
 * Sending a Chat turn for an eval, and timing it.
 *
 * Eval files never call `send` on eve's context or session directly. They go
 * through `sendTurn`, which always passes the `x-sage-*` headers. eve drops
 * request headers between turns of one session, so a follow-up turn without
 * them would quietly run the agent's default model with thinking on.
 *
 * Timing comes from the event stream, not from a clock in the eval process,
 * so it measures the server's work and not the client's wait:
 * - first visible word: from the `delivery.consumed` that took in the
 *   message to the first non-blank text `content.delta`, or to the first
 *   text `content.completed` when the model did not stream. eve 1.0 stamps a
 *   delta with the time of the last line it stored before it, such as the end
 *   of the model's thinking or the start of its run. With Thinking off, that
 *   leaves out the model's wait for its first token. Reasoning does not count,
 *   because the person sees nothing until the reply starts.
 * - total: from that `delivery.consumed` to the last event of the turn.
 * - tool time: the time any tool call was running, from `call.requested` to
 *   `call.settled`, with overlapping calls counted once.
 *
 * With memory on, `sendTurn` also notes what Sage's memory added before the
 * reply. eve adds those records to the model's context but not to the session
 * stream, so the runner's recall proxy writes each recall to a log
 * (`SAGE_EVAL_RECALL_LOG`, see `scripts/eval/recall-proxy.ts`). `sendTurn`
 * reads the lines the turn added and rebuilds the records with the agent's
 * own `recallRecords`.
 */
import { closeSync, fstatSync, openSync, readSync, statSync } from "node:fs";

import type {
  EveEvalActionStatus,
  EveEvalSession,
  EveEvalToolCall,
  EveEvalTurn,
} from "eve/evals";
import { type Held, recallRecords } from "../../agent/lib/recall.ts";
import {
  ENV_RECALL_LOG,
  type RecalledRecord,
  type Setup,
  TIMELINE_EVENT_TYPES,
  type TimelineEntry,
  type TimelineEventType,
  type ToolCall,
  type TurnPart,
  type TurnPartKind,
  type TurnTiming,
} from "./schema.ts";
import { setupHeaders } from "./setup.ts";

/** Anything with eve's `send`: the eval context `t`, or a session. */
export interface TurnSender {
  send: EveEvalSession["send"];
}

/** The fields of a stream event that timing reads. A `SessionStreamEvent` fits. */
export interface TimedEvent {
  readonly data?: unknown;
  readonly meta?: { readonly at?: string };
  readonly type: string;
}

export interface TurnMeasure {
  /** The model id of each model attempt, in order, from `model.started`. */
  stepModelIds: string[];
  timing: TurnTiming;
}

/** What Sage's memory added before a reply, read from the recall log. */
export interface TurnRecall {
  /** The records the agent added, in its order. Empty when it added none. */
  recalled: RecalledRecord[];
  /** True when no recall for the message came back with an answer. */
  recallFailed: boolean;
}

export interface TimedTurn extends TurnMeasure, Partial<TurnRecall> {
  turn: EveEvalTurn;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function timeOf(event: TimedEvent): number | undefined {
  const at = event.meta?.at;
  if (typeof at !== "string") {
    return undefined;
  }
  const ms = Date.parse(at);
  return Number.isNaN(ms) ? undefined : ms;
}

function field(event: TimedEvent, name: string): unknown {
  return isRecord(event.data) ? event.data[name] : undefined;
}

function hasText(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/** Whether a `delivery.consumed` took in text the person sent. */
function consumedText(event: TimedEvent): boolean {
  const parts = field(event, "parts");
  return (
    event.type === "delivery.consumed" &&
    Array.isArray(parts) &&
    parts.some(
      (part) => isRecord(part) && part.kind === "text" && hasText(part.text)
    )
  );
}

/** The events of the last turn: from the delivery that took in its message. */
function lastTurnEvents(events: readonly TimedEvent[]): readonly TimedEvent[] {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (consumedText(events[index])) {
      return events.slice(index);
    }
  }
  return events;
}

/**
 * The kind of each content part, from its `content.completed`. A delta may
 * leave out its kind, and its part's completion names it.
 */
function partKinds(events: readonly TimedEvent[]): Map<string, unknown> {
  const kinds = new Map<string, unknown>();
  for (const event of events) {
    const partId = field(event, "partId");
    if (event.type === "content.completed" && typeof partId === "string") {
      kinds.set(partId, field(event, "kind"));
    }
  }
  return kinds;
}

/** Whether an event shows the person reply text: a delta or a finished part. */
function showsText(event: TimedEvent, kinds: Map<string, unknown>): boolean {
  if (event.type === "content.delta") {
    const partId = field(event, "partId");
    const kind =
      field(event, "kind") ??
      (typeof partId === "string" ? kinds.get(partId) : undefined);
    return kind === "text" && hasText(field(event, "delta"));
  }
  return (
    event.type === "content.completed" &&
    field(event, "kind") === "text" &&
    hasText(field(event, "value"))
  );
}

/** When the person first sees reply text, if they ever do. */
function firstVisibleAt(events: readonly TimedEvent[]): number | undefined {
  const kinds = partKinds(events);
  for (const event of events) {
    const at = timeOf(event);
    if (at !== undefined && showsText(event, kinds)) {
      return at;
    }
  }
  return undefined;
}

function callIdOf(event: TimedEvent): string | undefined {
  const callId = field(event, "callId");
  return typeof callId === "string" ? callId : undefined;
}

/** Milliseconds covered by at least one interval. */
function unionMs(intervals: [number, number][]): number {
  const sorted = [...intervals].sort(([a], [b]) => a - b);
  let total = 0;
  let end = Number.NEGATIVE_INFINITY;
  for (const [from, to] of sorted) {
    const begin = Math.max(from, end);
    if (to > begin) {
      total += to - begin;
    }
    end = Math.max(end, to);
  }
  return total;
}

function toolMsOf(events: readonly TimedEvent[]): number {
  const requestedAt = new Map<string, number>();
  const intervals: [number, number][] = [];
  for (const event of events) {
    const at = timeOf(event);
    if (at === undefined) {
      continue;
    }
    if (event.type === "call.requested") {
      const id = callIdOf(event);
      if (id !== undefined) {
        requestedAt.set(id, at);
      }
    } else if (event.type === "call.settled") {
      const id = callIdOf(event);
      const from = id === undefined ? undefined : requestedAt.get(id);
      if (from !== undefined) {
        intervals.push([from, at]);
      }
    }
  }
  return unionMs(intervals);
}

/**
 * Timing and step models for the last turn in `events`. Events without a
 * usable `meta.at` are skipped. A turn with no events times as zero.
 */
export function measureTurn(events: readonly TimedEvent[]): TurnMeasure {
  const turnEvents = lastTurnEvents(events);
  const times = turnEvents.flatMap((event) => timeOf(event) ?? []);
  const stepModelIds = turnEvents.flatMap((event) => {
    const modelId = field(event, "modelId");
    return event.type === "model.started" && typeof modelId === "string"
      ? [modelId]
      : [];
  });
  if (times.length === 0) {
    return {
      stepModelIds,
      timing: { firstVisibleMs: null, toolMs: 0, totalMs: 0 },
    };
  }
  const [startMs] = times;
  const visibleAt = firstVisibleAt(turnEvents);
  return {
    stepModelIds,
    timing: {
      firstVisibleMs:
        visibleAt === undefined ? null : Math.max(visibleAt - startMs, 0),
      toolMs: toolMsOf(turnEvents),
      totalMs: Math.max(Math.max(...times) - startMs, 0),
    },
  };
}

/** A turn's reasoning and text parts, and its short timeline, as `schema.ts` defines them. */
export interface TurnDetails {
  parts: TurnPart[];
  timeline: TimelineEntry[];
}

function textOf(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function countOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

function recordOf(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function partKindOf(value: unknown): TurnPartKind | undefined {
  if (value === "reasoning" || value === "text") {
    return value;
  }
  return undefined;
}

/** The reasoning and text parts that finished in the turn, in the order they finished. */
function turnPartsOf(events: readonly TimedEvent[]): TurnPart[] {
  return events.flatMap((event) => {
    const kind = partKindOf(field(event, "kind"));
    const partId = textOf(field(event, "partId"));
    if (event.type !== "content.completed" || kind === undefined) {
      return [];
    }
    if (partId === undefined) {
      return [];
    }
    const phase = textOf(field(event, "phase"));
    return [
      {
        kind,
        partId,
        ...(phase === undefined ? {} : { phase }),
        text: textOf(field(event, "value")) ?? null,
      },
    ];
  });
}

/** The timeline's type of an event, or undefined for an event the timeline does not keep. */
function timelineTypeOf(type: string): TimelineEventType | undefined {
  return TIMELINE_EVENT_TYPES.find((known) => known === type);
}

/** Drops the fields an event did not have, so each entry holds only what it carries. */
function entryOf(fields: Record<string, unknown>): TimelineEntry {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined)
  ) as TimelineEntry;
}

/**
 * One kept event as a timeline entry. Ids, model ids, outcomes, finish reasons,
 * tool names, and token counts are kept. A delta keeps its part's id, kind, and
 * phase, and a finished part keeps no text, so no event carries the words it
 * streamed.
 */
function timelineEntryOf(
  type: TimelineEventType,
  event: TimedEvent,
  atMs: number,
  part: { kind: string | undefined; phase: string | undefined }
): TimelineEntry {
  const owner = recordOf(field(event, "owner"));
  const usage = recordOf(field(event, "usage"));
  switch (type) {
    case "model.started":
      return entryOf({
        atMs,
        attempt: countOf(field(event, "attempt")),
        modelId: textOf(field(event, "modelId")),
        runId: textOf(field(event, "runId")),
        type,
      });
    case "model.retried":
      return entryOf({
        atMs,
        attempt: countOf(field(event, "attempt")),
        runId: textOf(field(event, "runId")),
        type,
      });
    case "model.settled":
      return entryOf({
        atMs,
        finishReason: textOf(field(event, "finishReason")),
        generationId: textOf(field(event, "generationId")),
        outcome: textOf(field(event, "outcome")),
        runId: textOf(field(event, "runId")),
        type,
      });
    case "call.requested":
      return entryOf({
        atMs,
        callId: textOf(field(event, "callId")),
        name: textOf(recordOf(field(event, "capability")).name),
        runId: textOf(owner.runId),
        type,
      });
    case "call.settled":
      return entryOf({
        atMs,
        callId: textOf(field(event, "callId")),
        outcome: textOf(field(event, "outcome")),
        type,
      });
    case "usage.recorded":
      return entryOf({
        atMs,
        cacheReadTokens: countOf(usage.cacheReadTokens),
        cacheWriteTokens: countOf(usage.cacheWriteTokens),
        callId: textOf(owner.callId),
        inputTokens: countOf(usage.inputTokens),
        outputTokens: countOf(usage.outputTokens),
        runId: textOf(owner.runId),
        type,
      });
    case "content.completed":
    case "content.delta":
      return entryOf({
        atMs,
        kind: part.kind,
        partId: textOf(field(event, "partId")),
        phase: part.phase,
        runId: textOf(field(event, "runId")),
        type,
      });
    default:
      return entryOf({ atMs, type });
  }
}

/**
 * The parts and the timeline of the last turn in `events`, from the same events
 * `measureTurn` reads. The timeline's times run from the turn's first timed
 * event. It keeps the first `content.delta` of each part and no other delta.
 * A delta carries no phase, so it takes its part's from the part's completion.
 */
export function turnDetailsOf(events: readonly TimedEvent[]): TurnDetails {
  const turnEvents = lastTurnEvents(events);
  const [startMs] = turnEvents.flatMap((event) => timeOf(event) ?? []);
  const kinds = partKinds(turnEvents);
  const parts = turnPartsOf(turnEvents);
  const phases = new Map(parts.map((part) => [part.partId, part.phase]));
  const deltaParts = new Set<string>();
  const timeline: TimelineEntry[] = [];
  for (const event of turnEvents) {
    const at = timeOf(event);
    const type = timelineTypeOf(event.type);
    if (at === undefined || startMs === undefined || type === undefined) {
      continue;
    }
    const partId = textOf(field(event, "partId"));
    if (type === "content.delta") {
      if (partId === undefined || deltaParts.has(partId)) {
        continue;
      }
      deltaParts.add(partId);
    }
    const part = {
      kind:
        textOf(field(event, "kind")) ??
        (partId === undefined ? undefined : textOf(kinds.get(partId))),
      phase:
        textOf(field(event, "phase")) ??
        (partId === undefined ? undefined : phases.get(partId)),
    };
    timeline.push(
      timelineEntryOf(type, event, Math.max(at - startMs, 0), part)
    );
  }
  return { parts, timeline };
}

/** The size of the recall log, which is where a turn's new lines start. */
export function recallLogSize(file: string): number {
  try {
    return statSync(file).size;
  } catch {
    // The proxy makes the file with the first recall.
    return 0;
  }
}

/**
 * The lines of the recall log after byte `from`, parsed. A line not yet
 * ended, or not JSON, is left out.
 */
export function readRecallLines(file: string, from: number): unknown[] {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch {
    return [];
  }
  let bytes: Buffer;
  try {
    const { size } = fstatSync(fd);
    const start = size < from ? 0 : from;
    bytes = Buffer.alloc(size - start);
    let read = 0;
    while (read < bytes.length) {
      const got = readSync(fd, bytes, read, bytes.length - read, start + read);
      if (got === 0) {
        break;
      }
      read += got;
    }
    bytes = bytes.subarray(0, read);
  } finally {
    closeSync(fd);
  }
  const text = bytes.toString("utf8");
  const ended = text.slice(0, text.lastIndexOf("\n") + 1);
  const lines: unknown[] = [];
  for (const line of ended.split("\n")) {
    if (line.length === 0) {
      continue;
    }
    try {
      lines.push(JSON.parse(line));
    } catch {
      // A broken line is a recall the turn cannot count.
    }
  }
  return lines;
}

function knownIds(value: unknown): Set<string> {
  return new Set(
    Array.isArray(value)
      ? value.filter((id): id is string => typeof id === "string")
      : []
  );
}

/**
 * What recall added before the reply to `message`, from the log lines the turn
 * wrote. A line counts when its `latest`, the start of the newest message,
 * begins the message sent. Sage answered it when the status is 2xx and the
 * answer is an object. The records are rebuilt the way the agent built them,
 * leaving out what the request said the session held.
 */
export function recallOfTurn(
  lines: readonly unknown[],
  message: string
): TurnRecall {
  const sent = message.trim();
  const recalled: RecalledRecord[] = [];
  const seen = new Set<string>();
  let answered = false;
  for (const line of lines) {
    if (!(isRecord(line) && isRecord(line.request))) {
      continue;
    }
    const { request } = line;
    const latest =
      typeof request.latest === "string" ? request.latest.trim() : "";
    if (latest.length === 0 || !sent.startsWith(latest)) {
      continue;
    }
    const status = typeof line.status === "number" ? line.status : 0;
    if (status < 200 || status > 299 || !isRecord(line.response)) {
      continue;
    }
    answered = true;
    const held: Held = {
      aboutDone: request.wantAbout === false,
      ids: knownIds(request.known),
    };
    for (const record of recallRecords(line.response, held)) {
      if (!seen.has(record.id)) {
        seen.add(record.id);
        recalled.push({ content: record.content, id: record.id });
      }
    }
  }
  return { recalled, recallFailed: !answered };
}

export interface SendTurnOptions {
  /**
   * The recall log to read. Defaults to `SAGE_EVAL_RECALL_LOG`, which the
   * runner sets for memory-on chat passes only.
   */
  recallLog?: string;
}

/**
 * Sends one message with the setup's `x-sage-*` headers and times the turn.
 * Pass the eval context `t` for a first message, or a session for a follow-up.
 * With a recall log, it also returns what memory added before the reply.
 */
export async function sendTurn(
  target: TurnSender,
  text: string,
  setup: Setup,
  options: SendTurnOptions = {}
): Promise<TimedTurn> {
  // Built first, so an unsupported thinking value stops before anything is sent.
  const headers = setupHeaders(setup);
  const recallLog = options.recallLog ?? process.env[ENV_RECALL_LOG];
  const from =
    recallLog === undefined || recallLog.length === 0
      ? undefined
      : recallLogSize(recallLog);
  const turn = await target.send(text, { headers });
  const timed: TimedTurn = { ...measureTurn(turn.events), turn };
  if (recallLog === undefined || from === undefined) {
    return timed;
  }
  // The proxy writes a recall's line before the agent reads Sage's answer, so
  // the line is there once the turn has ended. Chat passes send one turn at a
  // time, so the new lines are this turn's.
  return { ...timed, ...recallOfTurn(readRecallLines(recallLog, from), text) };
}

/**
 * A call's status as a transcript row stores it. A call that was interrupted,
 * or never ran because its turn ended, did not complete, so it counts as
 * failed.
 */
function transcriptCallStatus(status: EveEvalActionStatus): ToolCall["status"] {
  switch (status) {
    case "completed":
    case "failed":
    case "pending":
    case "rejected":
      return status;
    default:
      return "failed";
  }
}

/** The tool calls of a turn in the shape a transcript row stores. */
export function toTranscriptToolCalls(
  calls: readonly EveEvalToolCall[]
): ToolCall[] {
  return calls.map((call) => ({
    // eve's JSON types are readonly and the schema's are not. The values are the same.
    input: call.input as ToolCall["input"],
    name: call.name,
    ...(call.output === undefined
      ? {}
      : { output: call.output as ToolCall["output"] }),
    status: transcriptCallStatus(call.status),
  }));
}

/**
 * A turn's status as the "turn works" check reads it. A turn that waits for
 * a person is waiting. One that was cancelled, or whose delivery had not
 * settled when the watch stopped, did not finish, so it counts as failed.
 */
export function turnWorksStatus(
  status: EveEvalTurn["status"] | undefined
): TurnWorksInput["status"] {
  if (status === "completed") {
    return "completed";
  }
  return status === "awaiting-input" ? "waiting" : "failed";
}

// ---------------------------------------------------------------------------
// "Turn works"
// ---------------------------------------------------------------------------

const THINK_TAG = /<\/?think(?:ing)?>/iu;
/**
 * What a model prints when its tool call comes out as text instead of a call.
 * The `<|...|>` pattern is any special token, which covers lfm2.5's
 * `<|tool_call_start|>`, Llama's `<|python_tag|>`, and gpt-oss's
 * `<|channel|>` and `<|call|>`. It needs both bars and a short name, so a bar
 * in ordinary writing does not match. gpt-oss also names the function after
 * `to=functions.`.
 */
const TOOL_CALL_SYNTAX = [
  /<\/?tool_call>/iu,
  /<\|?tool_call\|?>/iu,
  /<function[=\s>]/iu,
  /<\|[^\s<>|]{1,64}\|>/u,
  /\bto=functions\.\w/u,
  /\[TOOL_CALLS?\]/u,
  /"name"\s*:\s*"[^"]+"\s*,\s*"(?:arguments|parameters)"\s*:/u,
] as const;
const OLLAMA_PREFIX = "ollama/";
/**
 * eve records a Claude model by its AI Gateway id, with a dot before the last
 * version number, so a step of `claude-haiku-5-5` shows as `claude-haiku-5.5`.
 */
const CLAUDE_VERSION = /^(claude-[a-z]+-\d+)-(\d+)$/u;

function bareModelId(id: string): string {
  return id.startsWith(OLLAMA_PREFIX) ? id.slice(OLLAMA_PREFIX.length) : id;
}

/** A model id as eve records it, without the `ollama/` prefix. */
function recordedModelId(id: string): string {
  return bareModelId(id).replace(CLAUDE_VERSION, "$1.$2");
}

export interface TurnWorksInput {
  /** The chat model the setup asked for. */
  chatModel: string;
  /** Whether the turn parked on a question for the person instead of ending. */
  parkedOnInput?: boolean;
  replyText: string;
  status: "completed" | "failed" | "waiting";
  stepModelIds: readonly string[];
}

/**
 * The "turn works" check: the turn finished, the reply is visible text with no
 * `<think>` tags or tool-call syntax in it, and every step ran the model the
 * setup asked for. `problems` lists each way it failed, in plain words.
 */
export function checkTurnWorks(input: TurnWorksInput): {
  pass: boolean;
  problems: string[];
} {
  const problems: string[] = [];
  if (input.status === "failed") {
    problems.push("the turn failed");
  }
  if (input.parkedOnInput === true) {
    problems.push("the turn stopped to wait for input");
  }
  if (input.status !== "failed" && input.replyText.trim().length === 0) {
    problems.push("the reply is empty");
  }
  if (THINK_TAG.test(input.replyText)) {
    problems.push("the reply leaks a <think> tag");
  }
  if (TOOL_CALL_SYNTAX.some((pattern) => pattern.test(input.replyText))) {
    problems.push("the reply leaks tool-call syntax");
  }
  const asked = bareModelId(input.chatModel);
  const others = [
    ...new Set(
      input.stepModelIds
        .filter((id) => recordedModelId(id) !== recordedModelId(asked))
        .map(bareModelId)
    ),
  ];
  if (others.length > 0) {
    problems.push(
      `the setup asked for ${asked} but a step ran ${others.join(", ")}`
    );
  }
  return { pass: problems.length === 0, problems };
}
