import {
  booleanOr,
  fail,
  join,
  list,
  nullableNumber,
  numberOr,
  object,
  optionalText,
  parseWith,
  requiredText,
  textList,
  textOr,
} from "./sweep-parse.ts";
import type {
  DetailsItem,
  DetailsTurn,
  JudgeCall,
  JudgeCallRef,
  ParseOutcome,
  ReportDetails,
  TimelineEntry,
  TurnPart,
} from "./sweep-types.ts";

// A tolerant reader for the details file that agent/evals/lib/schema.ts
// (reportDetailsSchema) describes. It follows sweep-parse.ts: fields it does not
// know are ignored, a field with the wrong type names its path, and another
// schema version is "unsupported". A details file is optional, so the caller
// decides what a missing one means.

type Obj = Record<string, unknown>;

/** Parses one `<sweepId>__<setupId>__<person>.details.json`. */
export function parseDetailsFile(raw: string): ParseOutcome<ReportDetails> {
  return parseWith(raw, readDetails);
}

function readDetails(root: Obj): ReportDetails {
  return {
    calls: recordOf(root, "calls", readJudgeCall),
    items: recordOf(root, "items", readDetailsItem),
    person: requiredText(root, "person", ""),
    promptParts: recordOf(root, "promptParts", readPromptText),
    setupId: requiredText(root, "setupId", ""),
    sweepId: requiredText(root, "sweepId", ""),
  };
}

/** A JSON object whose values are read one by one. A missing object has none. */
function recordOf<T>(
  source: Obj,
  key: string,
  read: (value: unknown, path: string) => T,
  path = ""
): Record<string, T> {
  const value = source[key];
  if (value === undefined || value === null) {
    return {};
  }
  const here = join(path, key);
  const entries = object(value, here);
  return Object.fromEntries(
    Object.entries(entries).map(([name, child]) => [
      name,
      read(child, `${here}.${name}`),
    ])
  );
}

function optionalNumber(
  source: Obj,
  key: string,
  path: string
): number | undefined {
  return nullableNumber(source, key, path) ?? undefined;
}

/** Text that may be null, as a part's words are when they were stored by reference. */
function nullableText(source: Obj, key: string, path: string): string | null {
  const value = source[key];
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string") {
    return fail(join(path, key), "text or null");
  }
  return value;
}

function readPromptText(value: unknown, path: string): string {
  if (typeof value !== "string") {
    return fail(path, "text");
  }
  return value;
}

function readJudgeCall(value: unknown, path: string): JudgeCall {
  const call = object(value, path);
  return {
    cached: booleanOr(call, "cached", false, path),
    callId: requiredText(call, "callId", path),
    costUsd: nullableNumber(call, "costUsd", path),
    durationMs: numberOr(call, "durationMs", 0, path),
    error: optionalText(call, "error", path),
    label: textOr(call, "label", "", path),
    model: textOr(call, "model", "", path),
    parts: textList(call, "parts", path),
    rawText: optionalText(call, "rawText", path),
    ref:
      call.ref === undefined || call.ref === null
        ? undefined
        : readRef(call.ref, join(path, "ref")),
    schemaName: textOr(call, "schemaName", "", path),
    startedAt: textOr(call, "startedAt", "", path),
    system: textOr(call, "system", "", path),
    thinking: optionalText(call, "thinking", path),
    usage:
      call.usage === undefined || call.usage === null
        ? undefined
        : readUsage(call.usage, join(path, "usage")),
  };
}

function readRef(value: unknown, path: string): JudgeCallRef {
  const ref = object(value, path);
  return {
    itemId: requiredText(ref, "itemId", path),
    repeat: numberOr(ref, "repeat", 1, path),
    turnIndex: optionalNumber(ref, "turnIndex", path),
  };
}

function readUsage(
  value: unknown,
  path: string
): NonNullable<JudgeCall["usage"]> {
  const usage = object(value, path);
  return {
    cachedInputTokens: optionalNumber(usage, "cachedInputTokens", path),
    inputTokens: numberOr(usage, "inputTokens", 0, path),
    outputTokens: numberOr(usage, "outputTokens", 0, path),
  };
}

function readDetailsItem(value: unknown, path: string): DetailsItem {
  const item = object(value, path);
  return {
    calls: textList(item, "calls", path),
    turns: recordOf(item, "turns", readDetailsTurn, path),
  };
}

function readDetailsTurn(value: unknown, path: string): DetailsTurn {
  const turn = object(value, path);
  return {
    calls: textList(turn, "calls", path),
    parts: list(turn, "parts", readTurnPart, path),
    timeline: list(turn, "timeline", readTimelineEntry, path),
  };
}

function readTurnPart(value: unknown, path: string): TurnPart {
  const part = object(value, path);
  return {
    kind: textOr(part, "kind", "", path),
    partId: requiredText(part, "partId", path),
    phase: optionalText(part, "phase", path),
    text: nullableText(part, "text", path),
  };
}

function readTimelineEntry(value: unknown, path: string): TimelineEntry {
  const entry = object(value, path);
  return {
    atMs: numberOr(entry, "atMs", 0, path),
    attempt: optionalNumber(entry, "attempt", path),
    cacheReadTokens: optionalNumber(entry, "cacheReadTokens", path),
    cacheWriteTokens: optionalNumber(entry, "cacheWriteTokens", path),
    callId: optionalText(entry, "callId", path),
    finishReason: optionalText(entry, "finishReason", path),
    generationId: optionalText(entry, "generationId", path),
    inputTokens: optionalNumber(entry, "inputTokens", path),
    kind: optionalText(entry, "kind", path),
    modelId: optionalText(entry, "modelId", path),
    name: optionalText(entry, "name", path),
    outcome: optionalText(entry, "outcome", path),
    outputTokens: optionalNumber(entry, "outputTokens", path),
    partId: optionalText(entry, "partId", path),
    phase: optionalText(entry, "phase", path),
    runId: optionalText(entry, "runId", path),
    type: textOr(entry, "type", "", path),
  };
}
