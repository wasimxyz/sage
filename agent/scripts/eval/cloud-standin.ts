// The cloud stand-in: lets an eval run Chat and Dream on a cloud model.
//
// Sage and Chat only ever talk to Ollama on this Mac, and that stays true for
// every build people use. For an eval, a sweep may still name a cloud model
// from `agent/evals/lib/cloud-models.ts`, so a local model can be compared with
// one that is far larger on the same made-up people. The runner then puts this
// server between the eval's Sage and Chat and its pinned Ollama:
//
// - It answers like Ollama, on its own port on 127.0.0.1. Only an eval-built
//   Sage (`SAGE_EVAL_OLLAMA_PORT`) and the eval's Chat server
//   (`OLLAMA_BASE_URL`) are pointed at it.
// - It lists the cloud models in `/api/tags` as if they were pulled, without
//   `remote_host`, so Sage's and Chat's local-model checks let them through.
// - A `/api/generate` (Dream) or `/api/chat` (Chat) call for a cloud model goes
//   where the sweep's `cloud` says. On the Claude plan (`claude`, the
//   default), it is one `claude -p` run, with Chat's tool calls written as
//   JSON (`cloud-standin-plan.ts`). On AI Gateway (`gateway`), it is a real
//   model call with real tool calls. Every other call, and every call for a
//   local model, goes on to the pinned Ollama unchanged.
//
// It runs inside the runner process, which already holds any gateway key, the
// run folder, and the spending ledger, so no new child process gets a
// credential. Each call reserves its estimated cost and settles what it cost.
// On the plan, a call that meets the usage limit marks the run as the judge's
// calls do, and the runner runs the step again once the limit resets. Its log
// holds model names, token counts, costs, and error names, never the text of a
// prompt or a reply.

import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import http from "node:http";
import { fileURLToPath } from "node:url";

import {
  createGateway,
  generateText,
  jsonSchema,
  type LanguageModel,
  type LanguageModelUsage,
  type ModelMessage,
  NoObjectGeneratedError,
  Output,
  streamText,
  type TextStreamPart,
  type ToolSet,
  tool,
} from "ai";

import {
  ClaudePlanLimitError,
  createClaudeCliModel,
  planLimitIn,
} from "../../evals/lib/claude-cli.ts";
import {
  markPlanLimit,
  PLAN_LIMIT_REASON,
  planLimitReached,
  withClaudeSlot,
} from "../../evals/lib/claude-plan.ts";
import { cloudGatewayId } from "../../evals/lib/cloud-models.ts";
import { reserve, settle } from "../../evals/lib/ledger.ts";
import {
  costUsd,
  estimateUsd,
  type ModelPrice,
} from "../../evals/lib/prices.ts";
import type { ClaudeEffort, Cloud } from "../../evals/lib/schema.ts";
import {
  PLAN_DREAM_SYSTEM,
  planChatAnswer,
  planChatPrompt,
  planEffort,
} from "./cloud-standin-plan.ts";

/** The stand-in's log, inside the run folder. */
export const STANDIN_LOG_NAME = "cloud-standin.log";

/** The ledger label of a stand-in call, so a report can tell it from the judge's. */
export const STANDIN_LEDGER_LABEL = "cloud model";

/** The tags the gateway records each call under, next to the sweep id. */
const GATEWAY_TAGS = ["sage-eval", "cloud-standin"] as const;

/**
 * Headers that belong to one connection, not to the message. Node sets them
 * again for each side, so the body still arrives byte for byte.
 */
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/** The most a request body may hold. Chat's longest history is far smaller. */
const MAX_BODY_BYTES = 32 * 1024 * 1024;
/** The reply cap when Dream names none. */
const DEFAULT_GENERATE_TOKENS = 4096;
/** The reply cap when Chat names none. Thinking counts toward it. */
const DEFAULT_CHAT_TOKENS = 8192;
/** What a reply is expected to take, for the ledger's reservation. */
const EXPECTED_GENERATE_TOKENS = 600;
const EXPECTED_CHAT_TOKENS = 1200;
/** How many of the model's own tool-calling turns are kept for their thinking. */
const MAX_REMEMBERED_TURNS = 2000;
/** The keywords Anthropic's structured outputs reject. The stand-in holds them itself. */
const UNSUPPORTED_SCHEMA_KEYS = [
  "exclusiveMaximum",
  "exclusiveMinimum",
  "maxItems",
  "maxLength",
  "maximum",
  "minItems",
  "minLength",
  "minimum",
  "multipleOf",
] as const;
const THINKING_ERROR = /signature|thinking/iu;
const NS_PER_MS = 1_000_000;

/** What builds a Claude plan model: the name Claude Code knows, and the effort. */
export interface PlanModelInput {
  effort?: ClaudeEffort;
  model: string;
}

export interface CloudStandInOptions {
  /** The pinned Ollama, such as `127.0.0.1:11436`. Everything else goes there. */
  backendHost: string;
  /**
   * The spending cap, in dollars. It holds on AI Gateway, where the stand-in
   * pays from the judge's account, so the cap counts the whole ledger. On the
   * plan nothing is billed, as for the judge.
   */
  capUsd: number;
  /** How many `claude` processes may run at once. Tests lower it. */
  claudeSlots?: number;
  /** Where a cloud model's calls go: the sweep's `cloud`. */
  cloud: Cloud;
  /** Builds the AI Gateway model for a gateway id. Needed with `cloud: "gateway"`. Tests pass a mock. */
  languageModel?: (gatewayId: string) => LanguageModel;
  /** Where each call is written down, one JSON line each. */
  logFile: string;
  /** The cloud models the sweep names, from `CLOUD_MODELS`. */
  models: readonly string[];
  /** Builds the Claude plan model. Defaults to `claude -p`. Tests pass a mock. */
  planModel?: (input: PlanModelInput) => LanguageModel;
  /** Each cloud model's price, by its sweep name. */
  prices: Readonly<Record<string, ModelPrice>>;
  runDir: string;
  sweepId: string;
}

export interface CloudStandIn {
  /** `127.0.0.1:<port>`, as the runner's Ollama helpers take a host. */
  host: string;
  /**
   * How many calls the Claude plan's usage limit has stopped so far. A step
   * whose calls this counts did not get its answers, so the runner runs it
   * again once the limit resets.
   */
  limitedCalls: () => number;
  port: number;
  /** Closes the server and every open connection. Safe to call twice. */
  stop: () => Promise<void>;
  /** The base URL Chat's Ollama provider takes, ending in `/api`. */
  url: string;
}

/** One line of the stand-in's log. No prompt or reply text. */
export interface StandInLogLine {
  at: string;
  cachedInputTokens?: number;
  costUsd: number;
  /** The error's class name, when the call failed. */
  error?: string;
  inputTokens: number;
  model: string;
  ms: number;
  outputTokens: number;
  /** True when a Chat call was sent again without its thinking. */
  retried?: true;
  route: "chat" | "generate";
  /** `limit`: the Claude plan's usage limit stopped the call. `refused`: the spending cap did. */
  status: "error" | "limit" | "ok" | "refused";
}

type Json = Record<string, unknown>;

interface Served {
  digest: string;
  gatewayId: string;
  name: string;
  price: ModelPrice;
}

interface Context {
  /** How many calls the plan's usage limit stopped. */
  limited: { calls: number };
  options: CloudStandInOptions;
  served: Map<string, Served>;
  startedAt: string;
  /** The model's own assistant turns, by their first tool call id. */
  turns: Map<string, ModelMessage>;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Json {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function recordOf(value: unknown): Json {
  return isRecord(value) ? value : {};
}

function stringOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : undefined;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "Error";
}

function pathOf(url: string | undefined): string {
  const value = url ?? "/";
  const query = value.indexOf("?");
  return query === -1 ? value : value.slice(0, query);
}

/** Raw header pairs without the ones that belong to one connection. */
function messageHeaders(raw: readonly string[]): string[] {
  const kept: string[] = [];
  for (let index = 0; index + 1 < raw.length; index += 2) {
    const name = raw[index] ?? "";
    if (!HOP_BY_HOP.has(name.toLowerCase())) {
      kept.push(name, raw[index + 1] ?? "");
    }
  }
  return kept;
}

function sendJson(res: http.ServerResponse, status: number, body: Json): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    connection: "close",
    "content-length": Buffer.byteLength(text),
    "content-type": "application/json; charset=utf-8",
  });
  res.end(text);
}

/** The error shape Ollama's clients read: `{"error":{"message":…}}`. */
function sendError(
  res: http.ServerResponse,
  status: number,
  message: string
): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  sendJson(res, status, { error: { message } });
}

function readBody(req: http.IncomingMessage): Promise<Buffer | undefined> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        resolve(undefined);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      resolve(Buffer.concat(chunks));
    });
    req.on("error", reject);
  });
}

function parseJson(body: Buffer): Json | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.toString("utf8"));
  } catch {
    parsed = undefined;
  }
  return isRecord(parsed) ? parsed : undefined;
}

/** Aborts when the client goes away before the reply ends. */
function abortOnClose(res: http.ServerResponse): AbortSignal {
  const controller = new AbortController();
  res.on("close", () => {
    if (!res.writableFinished) {
      controller.abort();
    }
  });
  return controller.signal;
}

// ---------------------------------------------------------------------------
// Models, digests, and the ledger
// ---------------------------------------------------------------------------

/**
 * What each cloud model cost, by name, summed from the stand-in's log. Every
 * model in `models` gets an entry, so a model whose calls all failed shows $0.
 * A missing log or a damaged line counts as nothing.
 */
export function standInSpend(
  logFile: string,
  models: readonly string[]
): Record<string, number> {
  const spend: Record<string, number> = Object.fromEntries(
    models.map((model) => [model, 0])
  );
  let text = "";
  try {
    text = readFileSync(logFile, "utf8");
  } catch {
    return spend;
  }
  for (const line of text.split("\n")) {
    const parsed =
      line.trim() === "" ? undefined : parseJson(Buffer.from(line));
    if (
      parsed !== undefined &&
      typeof parsed.model === "string" &&
      typeof parsed.costUsd === "number" &&
      Number.isFinite(parsed.costUsd) &&
      parsed.costUsd >= 0
    ) {
      spend[parsed.model] = (spend[parsed.model] ?? 0) + parsed.costUsd;
    }
  }
  return spend;
}

/** The files that shape what a cloud model is sent. The plan path adds `claude-cli.ts`. */
const DIGEST_SOURCES = [
  import.meta.url,
  new URL("cloud-standin-plan.ts", import.meta.url).href,
];
const PLAN_DIGEST_SOURCES = [
  new URL("../../evals/lib/claude-cli.ts", import.meta.url).href,
];

/**
 * The digest `/api/tags` gives a cloud model. The eval's Dream cache keys on
 * it, so it changes when the backend, the gateway id, or the stand-in's source
 * changes, and only that model's Dream snapshots go stale.
 */
export function standInDigest(cloud: Cloud, gatewayId: string): string {
  const hash = createHash("sha256")
    .update(cloud)
    .update("\0")
    .update(gatewayId);
  const sources =
    cloud === "claude"
      ? [...DIGEST_SOURCES, ...PLAN_DIGEST_SOURCES]
      : DIGEST_SOURCES;
  for (const source of sources) {
    hash.update("\0").update(readFileSync(fileURLToPath(source)));
  }
  return hash.digest("hex");
}

/** The model factory the runner passes: AI Gateway, with the key it loaded. */
export function gatewayLanguageModel(
  credentials: Readonly<Record<string, string | undefined>>
): (gatewayId: string) => LanguageModel {
  const apiKey = credentials.AI_GATEWAY_API_KEY;
  const gateway = createGateway(
    apiKey === undefined || apiKey.length === 0 ? {} : { apiKey }
  );
  return (gatewayId) => gateway(gatewayId);
}

function providerOptions(sweepId: string) {
  return {
    gateway: { caching: "auto", tags: [...GATEWAY_TAGS, sweepId] },
  };
}

/** The cost the gateway reported for a call, if it reported one. */
function gatewayCost(metadata: unknown): number | undefined {
  const raw = recordOf(recordOf(metadata).gateway).cost;
  if (typeof raw === "string" && raw.trim().length === 0) {
    return;
  }
  if (typeof raw !== "number" && typeof raw !== "string") {
    return;
  }
  const cost = Number(raw);
  return Number.isFinite(cost) && cost >= 0 ? cost : undefined;
}

/**
 * What a plan call would have cost at API prices, as Claude Code reported it.
 * An answer in the wrong shape has no metadata, so the cost is on its usage.
 */
function planCost(
  metadata: unknown,
  usage?: LanguageModelUsage
): number | undefined {
  const raw =
    recordOf(recordOf(metadata).claude).costUsd ?? recordOf(usage?.raw).costUsd;
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0
    ? raw
    : undefined;
}

interface Tokens {
  cachedInputTokens?: number;
  inputTokens: number;
  outputTokens: number;
}

function tokensOf(usage: LanguageModelUsage | undefined): Tokens {
  const cached = usage?.inputTokenDetails?.cacheReadTokens;
  return {
    ...(cached === undefined ? {} : { cachedInputTokens: cached }),
    inputTokens: usage?.inputTokens ?? 0,
    outputTokens: usage?.outputTokens ?? 0,
  };
}

type Reservation = { id: string; ok: true } | { ok: false; reason: string };

function reserveCall(
  ctx: Context,
  served: Served,
  route: "chat" | "generate",
  promptChars: number,
  outputTokens: number
): Reservation {
  const estimate = estimateUsd(served.price, { outputTokens, promptChars });
  const { capUsd, cloud, runDir } = ctx.options;
  let reservation: ReturnType<typeof reserve>;
  try {
    // On the plan nothing is billed, so there is no cap, as for the judge.
    reservation = reserve(
      runDir,
      cloud === "gateway" ? capUsd : Number.MAX_VALUE,
      {
        estimateUsd: estimate,
        label: `${STANDIN_LEDGER_LABEL}: ${route}`,
        model: served.gatewayId,
      }
    );
  } catch (error) {
    return {
      ok: false,
      reason: `The spending ledger failed: ${messageOf(error)}`,
    };
  }
  if (!reservation.ok) {
    return { ok: false, reason: "The sweep's spending cap is reached." };
  }
  return reservation;
}

function settleCall(
  ctx: Context,
  served: Served,
  id: string,
  tokens: Tokens,
  metadata: unknown,
  usage?: LanguageModelUsage
): number {
  const cost =
    gatewayCost(metadata) ??
    planCost(metadata, usage) ??
    (tokens.inputTokens === 0 && tokens.outputTokens === 0
      ? 0
      : costUsd(served.price, tokens));
  try {
    settle(ctx.options.runDir, id, {
      ...tokens,
      costUsd: cost,
      model: served.gatewayId,
    });
  } catch {
    // The reservation stays open, so the ledger keeps counting the estimate.
  }
  return cost;
}

function writeLog(ctx: Context, line: StandInLogLine): void {
  try {
    appendFileSync(ctx.options.logFile, `${JSON.stringify(line)}\n`, {
      mode: 0o600,
    });
  } catch {
    // A line that could not be written loses only the log.
  }
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

/**
 * A copy of `schema` that Anthropic's structured outputs accept: every object
 * closed with `additionalProperties: false`, and no size or range keywords.
 * `fitToSchema` holds the array sizes afterwards.
 */
export function schemaForClaude(schema: unknown): unknown {
  if (Array.isArray(schema)) {
    return schema.map(schemaForClaude);
  }
  if (!isRecord(schema)) {
    return schema;
  }
  const copy: Json = {};
  for (const [key, value] of Object.entries(schema)) {
    if ((UNSUPPORTED_SCHEMA_KEYS as readonly string[]).includes(key)) {
      continue;
    }
    copy[key] =
      key === "enum" || key === "const" || key === "required"
        ? value
        : schemaForClaude(value);
  }
  if (copy.type === "object" || isRecord(copy.properties)) {
    copy.additionalProperties = false;
  }
  return copy;
}

/** `value` with each array cut to its schema's `maxItems`. */
export function fitToSchema(value: unknown, schema: unknown): unknown {
  if (!isRecord(schema)) {
    return value;
  }
  if (Array.isArray(value)) {
    const limit =
      typeof schema.maxItems === "number" && schema.maxItems >= 0
        ? schema.maxItems
        : value.length;
    return value.slice(0, limit).map((item) => fitToSchema(item, schema.items));
  }
  if (isRecord(value) && isRecord(schema.properties)) {
    const fitted: Json = {};
    for (const [key, item] of Object.entries(value)) {
      fitted[key] = fitToSchema(item, schema.properties[key]);
    }
    return fitted;
  }
  return value;
}

// ---------------------------------------------------------------------------
// Ollama messages and tools to AI SDK ones
// ---------------------------------------------------------------------------

interface OllamaToolCall {
  id: string;
  input: unknown;
  name: string;
}

function toolCallsOf(message: Json, index: number): OllamaToolCall[] {
  if (!Array.isArray(message.tool_calls)) {
    return [];
  }
  return message.tool_calls.flatMap((raw: unknown, position: number) => {
    const call = recordOf(raw);
    const fn = recordOf(call.function);
    const name = stringOf(fn.name);
    if (name.length === 0) {
      return [];
    }
    let input: unknown = fn.arguments ?? {};
    if (typeof input === "string") {
      try {
        input = JSON.parse(input);
      } catch {
        input = {};
      }
    }
    const id = stringOf(call.id);
    return [
      {
        id: id.length > 0 ? id : `call_${index}_${position}`,
        input: isRecord(input) ? input : {},
        name,
      },
    ];
  });
}

/** Ollama's assistant message as an AI SDK one, or nothing when it is empty. */
function assistantMessage(
  message: Json,
  calls: readonly OllamaToolCall[],
  remembered: ModelMessage | undefined
): ModelMessage | undefined {
  if (remembered !== undefined) {
    return remembered;
  }
  const content = stringOf(message.content);
  const parts: (
    | { text: string; type: "text" }
    | {
        input: unknown;
        toolCallId: string;
        toolName: string;
        type: "tool-call";
      }
  )[] = content.length > 0 ? [{ text: content, type: "text" }] : [];
  for (const call of calls) {
    parts.push({
      input: call.input,
      toolCallId: call.id,
      toolName: call.name,
      type: "tool-call",
    });
  }
  return parts.length > 0 ? { content: parts, role: "assistant" } : undefined;
}

/** Adds a tool result to the last tool message, or starts one. */
function addToolResult(
  out: ModelMessage[],
  call: { id: string; name: string },
  content: string
): void {
  const part = {
    output: { type: "text" as const, value: content },
    toolCallId: call.id,
    toolName: call.name,
    type: "tool-result" as const,
  };
  const last = out.at(-1);
  if (last?.role === "tool") {
    last.content.push(part);
  } else {
    out.push({ content: [part], role: "tool" });
  }
}

/** What converting one conversation keeps track of. */
interface Conversion {
  /** Each tool call's name, by its id. */
  names: Map<string, string>;
  out: ModelMessage[];
  /** The last assistant turn's tool calls that have no result yet. */
  unanswered: OllamaToolCall[];
}

function addAssistant(
  state: Conversion,
  message: Json,
  index: number,
  turns: ReadonlyMap<string, ModelMessage> | undefined
): void {
  const calls = toolCallsOf(message, index);
  for (const call of calls) {
    state.names.set(call.id, call.name);
  }
  state.unanswered = [...calls];
  const [first] = calls;
  const remembered = first === undefined ? undefined : turns?.get(first.id);
  const converted = assistantMessage(message, calls, remembered);
  if (converted !== undefined) {
    state.out.push(converted);
  }
}

function addTool(state: Conversion, message: Json, index: number): void {
  const named = stringOf(message.tool_call_id);
  const call =
    named.length > 0
      ? { id: named, name: state.names.get(named) ?? "" }
      : state.unanswered.shift();
  state.unanswered = state.unanswered.filter((item) => item.id !== call?.id);
  addToolResult(
    state.out,
    {
      id: call?.id ?? `call_${index}`,
      name: call?.name || stringOf(message.tool_name) || "unknown_tool",
    },
    stringOf(message.content)
  );
}

/**
 * Ollama's chat messages as AI SDK messages.
 *
 * Anthropic needs the model's signed thinking sent back inside a tool loop,
 * and Ollama's format has no place for the signature. So the stand-in keeps
 * each of the model's own tool-calling turns, by its first tool call id, and
 * sends that turn back as it was. Only turns after the last user message are
 * sent back that way: dropping the thinking of every earlier turn keeps the
 * rest valid, because Anthropic lets a conversation drop its oldest thinking.
 */
export function toModelMessages(
  raw: readonly unknown[],
  turns: ReadonlyMap<string, ModelMessage>
): ModelMessage[] {
  const messages = raw.map(recordOf);
  let lastUser = -1;
  for (const [index, message] of messages.entries()) {
    if (message.role === "user") {
      lastUser = index;
    }
  }
  const state: Conversion = { names: new Map(), out: [], unanswered: [] };
  for (const [index, message] of messages.entries()) {
    const { role } = message;
    if (role === "system" || role === "user") {
      const content = stringOf(message.content);
      if (content.length > 0) {
        state.out.push({ content, role });
      }
    } else if (role === "assistant") {
      addAssistant(state, message, index, index > lastUser ? turns : undefined);
    } else if (role === "tool") {
      addTool(state, message, index);
    } else {
      throw new Error("A message has a role the stand-in does not know.");
    }
  }
  return state.out;
}

/** The same messages without any thinking, for one retry. */
export function withoutThinking(messages: readonly ModelMessage[]): {
  dropped: boolean;
  messages: ModelMessage[];
} {
  let dropped = false;
  const kept = messages.flatMap((message): ModelMessage[] => {
    if (message.role !== "assistant" || typeof message.content === "string") {
      return [message];
    }
    const parts = message.content.filter((part) => {
      const thinking =
        part.type === "reasoning" || part.type === "reasoning-file";
      dropped ||= thinking;
      return !thinking;
    });
    return parts.length === 0 ? [] : [{ ...message, content: parts }];
  });
  return { dropped, messages: kept };
}

/** Ollama's tool list as AI SDK tools that the model may call and nothing runs. */
export function toTools(raw: unknown): ToolSet | undefined {
  if (!Array.isArray(raw) || raw.length === 0) {
    return;
  }
  const tools: ToolSet = {};
  for (const entry of raw) {
    const fn = recordOf(recordOf(entry).function);
    const name = stringOf(fn.name);
    if (name.length === 0) {
      continue;
    }
    const parameters = isRecord(fn.parameters)
      ? fn.parameters
      : { properties: {}, type: "object" };
    const description = stringOf(fn.description);
    tools[name] = tool({
      ...(description.length > 0 ? { description } : {}),
      inputSchema: jsonSchema(parameters as Parameters<typeof jsonSchema>[0]),
    });
  }
  return Object.keys(tools).length > 0 ? tools : undefined;
}

/** Ollama's `think` as AI SDK reasoning. A model's default is to think. */
function reasoningOf(think: unknown): "none" | "provider-default" {
  return think === false || think === "false" ? "none" : "provider-default";
}

function loadReason(body: Json): "load" | "unload" {
  return body.keep_alive === 0 || body.keep_alive === "0" ? "unload" : "load";
}

function doneReasonOf(finish: string | undefined): string {
  switch (finish) {
    case "length": {
      return "length";
    }
    case "tool-calls": {
      return "tool_calls";
    }
    case "content-filter": {
      return "content_filter";
    }
    default: {
      return "stop";
    }
  }
}

function remember(ctx: Context, messages: readonly ModelMessage[]): void {
  for (const message of messages) {
    if (message.role !== "assistant" || typeof message.content === "string") {
      continue;
    }
    const call = message.content.find((part) => part.type === "tool-call");
    if (call === undefined) {
      continue;
    }
    ctx.turns.delete(call.toolCallId);
    ctx.turns.set(call.toolCallId, message);
    while (ctx.turns.size > MAX_REMEMBERED_TURNS) {
      const oldest = ctx.turns.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      ctx.turns.delete(oldest);
    }
  }
}

// ---------------------------------------------------------------------------
// The two backends
// ---------------------------------------------------------------------------

/** The AI Gateway model of a cloud model. */
function gatewayModelOf(ctx: Context, served: Served): LanguageModel {
  const build = ctx.options.languageModel;
  if (build === undefined) {
    throw new Error("The cloud stand-in has no AI Gateway model.");
  }
  return build(served.gatewayId);
}

/** The Claude plan model of a cloud model, at an effort. */
function planModelOf(
  ctx: Context,
  served: Served,
  effort: ClaudeEffort | undefined
): LanguageModel {
  const input: PlanModelInput = {
    ...(effort === undefined ? {} : { effort }),
    model: served.name,
  };
  return ctx.options.planModel?.(input) ?? createClaudeCliModel(input);
}

/**
 * Runs one Claude plan call in a `claude` slot, ahead of the judge's calls,
 * since Sage and Chat wait on it with time limits of their own. Past the
 * plan's usage limit it starts no `claude` and fails at once. A call that
 * meets the limit marks the run, as the judge's calls do.
 */
async function onPlan<T>(ctx: Context, work: () => Promise<T>): Promise<T> {
  const { claudeSlots, runDir } = ctx.options;
  const stopIfLimited = (): void => {
    if (planLimitReached(runDir) !== undefined) {
      throw new ClaudePlanLimitError(PLAN_LIMIT_REASON);
    }
  };
  stopIfLimited();
  return await withClaudeSlot(
    runDir,
    async () => {
      stopIfLimited();
      try {
        return await work();
      } catch (error) {
        const limit = planLimitIn(error);
        if (limit !== undefined) {
          markPlanLimit(runDir, limit.message);
        }
        throw error;
      }
    },
    {
      priority: true,
      ...(claudeSlots === undefined ? {} : { slots: claudeSlots }),
    }
  );
}

/** A failed call's log status and what Sage or Chat is told. Counts a call the limit stopped. */
function failureOf(
  ctx: Context,
  served: Served,
  error: unknown
): { message: string; status: "error" | "limit" } {
  if (planLimitIn(error) !== undefined) {
    ctx.limited.calls += 1;
    return {
      message: `${served.name} was not called: ${PLAN_LIMIT_REASON}`,
      status: "limit",
    };
  }
  return {
    message: `${served.name} failed: ${messageOf(error)}`,
    status: "error",
  };
}

// ---------------------------------------------------------------------------
// Routes for a cloud model
// ---------------------------------------------------------------------------

/** What one Dream call came back with, on either backend. */
interface DreamAnswer {
  finish?: string;
  metadata?: unknown;
  /** The answer's object, when Dream sent a format and the model kept to it. */
  output?: unknown;
  text: string;
  usage?: LanguageModelUsage;
}

interface DreamCall {
  body: Json;
  maxOutputTokens: number;
  prompt: string;
  schema?: Json;
  signal: AbortSignal;
  system: string;
}

/** Dream's call, sent where the sweep's `cloud` says. */
async function dreamCall(
  ctx: Context,
  served: Served,
  call: DreamCall
): Promise<DreamAnswer> {
  const { schema } = call;
  const output =
    schema === undefined
      ? {}
      : {
          output: Output.object({
            schema: jsonSchema(
              schemaForClaude(schema) as Parameters<typeof jsonSchema>[0]
            ),
          }),
        };
  if (ctx.options.cloud === "claude") {
    // Thinking can't be turned off on the plan and counts toward the output
    // cap, so the call keeps Claude Code's own cap.
    const result = await onPlan(ctx, () =>
      generateText({
        abortSignal: call.signal,
        instructions: call.system.length > 0 ? call.system : PLAN_DREAM_SYSTEM,
        model: planModelOf(ctx, served, planEffort(call.body.think)),
        ...output,
        prompt: call.prompt,
      })
    );
    return {
      finish: result.finishReason,
      metadata: result.providerMetadata,
      ...(schema === undefined ? {} : { output: result.output }),
      text: result.text,
      usage: result.totalUsage,
    };
  }
  const result = await generateText({
    abortSignal: call.signal,
    ...(call.system.length > 0 ? { instructions: call.system } : {}),
    maxOutputTokens: call.maxOutputTokens,
    model: gatewayModelOf(ctx, served),
    ...output,
    prompt: call.prompt,
    providerOptions: providerOptions(ctx.options.sweepId),
    reasoning: reasoningOf(call.body.think),
  });
  return {
    finish: result.finishReason,
    metadata: result.providerMetadata,
    ...(schema === undefined ? {} : { output: result.output }),
    text: result.text,
    usage: result.totalUsage,
  };
}

async function cloudGenerate(
  ctx: Context,
  res: http.ServerResponse,
  body: Json,
  served: Served
): Promise<void> {
  const prompt = stringOf(body.prompt);
  const createdAt = () => new Date().toISOString();
  if (prompt.length === 0) {
    sendJson(res, 200, {
      created_at: createdAt(),
      done: true,
      done_reason: loadReason(body),
      model: served.name,
      response: "",
    });
    return;
  }
  const system = stringOf(body.system);
  const schema = isRecord(body.format) ? body.format : undefined;
  const maxOutputTokens =
    positiveInt(recordOf(body.options).num_predict) ?? DEFAULT_GENERATE_TOKENS;
  const reservation = reserveCall(
    ctx,
    served,
    "generate",
    prompt.length + system.length + JSON.stringify(schema ?? "").length,
    Math.min(maxOutputTokens, EXPECTED_GENERATE_TOKENS)
  );
  const started = Date.now();
  if (!reservation.ok) {
    writeLog(ctx, {
      at: createdAt(),
      costUsd: 0,
      inputTokens: 0,
      model: served.name,
      ms: 0,
      outputTokens: 0,
      route: "generate",
      status: "refused",
    });
    sendError(res, 500, reservation.reason);
    return;
  }
  let answer: DreamAnswer;
  try {
    answer = await dreamCall(ctx, served, {
      body,
      maxOutputTokens,
      prompt,
      ...(schema === undefined ? {} : { schema }),
      signal: abortOnClose(res),
      system,
    });
  } catch (error) {
    if (schema !== undefined && NoObjectGeneratedError.isInstance(error)) {
      // Ollama hands back whatever the model wrote. Dream checks it.
      answer = {
        finish: error.finishReason,
        text: error.text ?? "",
        usage: error.usage,
      };
    } else {
      settleCall(ctx, served, reservation.id, tokensOf(undefined), undefined);
      const failure = failureOf(ctx, served, error);
      writeLog(ctx, {
        at: createdAt(),
        costUsd: 0,
        error: errorName(error),
        inputTokens: 0,
        model: served.name,
        ms: Date.now() - started,
        outputTokens: 0,
        route: "generate",
        status: failure.status,
      });
      sendError(res, 500, failure.message);
      return;
    }
  }
  const text =
    schema === undefined || answer.output === undefined
      ? answer.text
      : JSON.stringify(fitToSchema(answer.output, schema));
  const tokens = tokensOf(answer.usage);
  const { finish } = answer;
  const cost = settleCall(
    ctx,
    served,
    reservation.id,
    tokens,
    answer.metadata,
    answer.usage
  );
  const ms = Date.now() - started;
  writeLog(ctx, {
    at: createdAt(),
    costUsd: cost,
    ...tokens,
    model: served.name,
    ms,
    route: "generate",
    status: "ok",
  });
  const reply = {
    created_at: createdAt(),
    done: true,
    done_reason: doneReasonOf(finish),
    eval_count: tokens.outputTokens,
    model: served.name,
    prompt_eval_count: tokens.inputTokens,
    response: text,
    total_duration: ms * NS_PER_MS,
  };
  if (body.stream === false) {
    sendJson(res, 200, reply);
    return;
  }
  const line = `${JSON.stringify(reply)}\n`;
  res.writeHead(200, {
    connection: "close",
    "content-length": Buffer.byteLength(line),
    "content-type": "application/x-ndjson",
  });
  res.end(line);
}

/** What one Chat call has produced so far. */
interface ChatReply {
  content: string;
  finish?: string;
  metadata?: unknown;
  thinking: string;
  tokens: Tokens;
  toolCalls: Json[];
  /** True once anything reached the client, or the reply held back for it. */
  wrote: boolean;
}

/** One Chat request, as each attempt at it needs it. */
interface ChatCall {
  body: Json;
  ctx: Context;
  /** Sends one stream line. Undefined when the client asked for one reply. */
  emit?: (message: Json) => void;
  maxOutputTokens: number;
  served: Served;
  signal: AbortSignal;
  tools?: ToolSet;
}

/** Passes one AI SDK stream part on, as a line or into the held-back reply. */
function relayPart(
  part: TextStreamPart<ToolSet>,
  reply: ChatReply,
  emit: ((message: Json) => void) | undefined
): void {
  switch (part.type) {
    case "error": {
      throw part.error;
    }
    case "abort": {
      throw new Error("The client went away.");
    }
    case "reasoning-delta":
    case "text-delta": {
      if (part.text.length === 0) {
        break;
      }
      reply.wrote = true;
      const key = part.type === "text-delta" ? "content" : "thinking";
      if (emit === undefined) {
        reply[key] += part.text;
      } else {
        emit({ [key]: part.text });
      }
      break;
    }
    case "tool-call": {
      reply.wrote = true;
      const input: unknown = part.input;
      const call = {
        function: {
          arguments: isRecord(input) ? input : {},
          name: part.toolName,
        },
        id: part.toolCallId,
      };
      if (emit === undefined) {
        reply.toolCalls.push(call);
      } else {
        emit({ tool_calls: [call] });
      }
      break;
    }
    case "finish-step": {
      reply.metadata = part.providerMetadata;
      break;
    }
    case "finish": {
      reply.tokens = tokensOf(part.totalUsage);
      reply.finish = part.finishReason;
      break;
    }
    default: {
      break;
    }
  }
}

/** Sends `messages` to the model once. Never throws: a failure comes back as `error`. */
async function attemptChat(
  call: ChatCall,
  messages: ModelMessage[]
): Promise<{ error?: unknown; reply: ChatReply }> {
  const reply: ChatReply = {
    content: "",
    thinking: "",
    tokens: tokensOf(undefined),
    toolCalls: [],
    wrote: false,
  };
  try {
    const result = streamText({
      abortSignal: call.signal,
      allowSystemInMessages: true,
      maxOutputTokens: call.maxOutputTokens,
      messages,
      model: gatewayModelOf(call.ctx, call.served),
      providerOptions: providerOptions(call.ctx.options.sweepId),
      reasoning: reasoningOf(call.body.think),
      ...(call.tools === undefined ? {} : { tools: call.tools }),
    });
    for await (const part of result.fullStream) {
      relayPart(part, reply, call.emit);
    }
    remember(call.ctx, (await result.response).messages);
  } catch (error) {
    return { error, reply };
  }
  return { reply };
}

/**
 * Sends `messages`, and once more without their thinking when Anthropic
 * refuses the thinking sent back, as when the history before it changed.
 * Anthropic's docs give that as the way to recover.
 */
async function chatWithRetry(
  call: ChatCall,
  messages: ModelMessage[]
): Promise<{ error?: unknown; reply: ChatReply; retried: boolean }> {
  const first = await attemptChat(call, messages);
  if (
    first.error === undefined ||
    first.reply.wrote ||
    !THINKING_ERROR.test(messageOf(first.error))
  ) {
    return { ...first, retried: false };
  }
  const stripped = withoutThinking(messages);
  if (!stripped.dropped) {
    return { ...first, retried: false };
  }
  return { ...(await attemptChat(call, stripped.messages)), retried: true };
}

/**
 * Sends `messages` once on the Claude plan, as one transcript, and reads the
 * reply and tool calls from the model's JSON answer. The whole answer comes
 * at once, then goes out as Ollama lines. Never throws: a failure comes back
 * as `error`.
 */
async function planChat(
  call: ChatCall,
  messages: readonly ModelMessage[]
): Promise<{ error?: unknown; reply: ChatReply }> {
  const reply: ChatReply = {
    content: "",
    thinking: "",
    tokens: tokensOf(undefined),
    toolCalls: [],
    wrote: false,
  };
  const prompt = planChatPrompt(messages, call.body.tools);
  let answer: unknown;
  try {
    const result = await onPlan(call.ctx, () =>
      generateText({
        abortSignal: call.signal,
        instructions: prompt.system,
        model: planModelOf(call.ctx, call.served, planEffort(call.body.think)),
        output: Output.object({
          schema: jsonSchema(prompt.schema as Parameters<typeof jsonSchema>[0]),
        }),
        prompt: prompt.user,
      })
    );
    answer = result.output;
    reply.tokens = tokensOf(result.totalUsage);
    reply.metadata = result.providerMetadata;
  } catch (error) {
    if (!NoObjectGeneratedError.isInstance(error)) {
      return { error, reply };
    }
    // Claude Code ran out of tries at the JSON. What it wrote is the reply.
    answer = { reply: error.text ?? "" };
    reply.tokens = tokensOf(error.usage);
    reply.metadata = {
      claude: { costUsd: planCost(undefined, error.usage) ?? null },
    };
  }
  const { content, toolCalls } = planChatAnswer(answer, prompt.toolNames);
  reply.content = content;
  reply.toolCalls = toolCalls.map((toolCall) => ({
    function: { arguments: toolCall.arguments, name: toolCall.name },
    id: `call_${randomUUID()}`,
  }));
  reply.finish = reply.toolCalls.length > 0 ? "tool-calls" : "stop";
  reply.wrote = content.length > 0 || reply.toolCalls.length > 0;
  if (call.emit !== undefined) {
    if (content.length > 0) {
      call.emit({ content });
    }
    for (const toolCall of reply.toolCalls) {
      call.emit({ tool_calls: [toolCall] });
    }
  }
  return { reply };
}

function chatLine(served: Served, message: Json, extra: Json = {}): string {
  return `${JSON.stringify({
    created_at: new Date().toISOString(),
    done: false,
    message: { content: "", role: "assistant", ...message },
    model: served.name,
    ...extra,
  })}\n`;
}

async function cloudChat(
  ctx: Context,
  res: http.ServerResponse,
  body: Json,
  served: Served
): Promise<void> {
  const createdAt = () => new Date().toISOString();
  const rawMessages = Array.isArray(body.messages) ? body.messages : [];
  if (rawMessages.length === 0) {
    sendJson(res, 200, {
      created_at: createdAt(),
      done: true,
      done_reason: loadReason(body),
      message: { content: "", role: "assistant" },
      model: served.name,
    });
    return;
  }
  let messages: ModelMessage[];
  try {
    messages = toModelMessages(rawMessages, ctx.turns);
  } catch (error) {
    sendError(res, 400, messageOf(error));
    return;
  }
  const maxOutputTokens =
    positiveInt(recordOf(body.options).num_predict) ??
    positiveInt(body.max_output_tokens) ??
    DEFAULT_CHAT_TOKENS;
  const reservation = reserveCall(
    ctx,
    served,
    "chat",
    JSON.stringify(rawMessages).length +
      JSON.stringify(body.tools ?? "").length,
    Math.min(maxOutputTokens, EXPECTED_CHAT_TOKENS)
  );
  if (!reservation.ok) {
    writeLog(ctx, {
      at: createdAt(),
      costUsd: 0,
      inputTokens: 0,
      model: served.name,
      ms: 0,
      outputTokens: 0,
      route: "chat",
      status: "refused",
    });
    sendError(res, 500, reservation.reason);
    return;
  }
  const started = Date.now();
  const write = (text: string): void => {
    if (!res.headersSent) {
      res.writeHead(200, {
        connection: "close",
        "content-type": "application/x-ndjson",
      });
    }
    res.write(text);
  };
  const streaming = body.stream !== false;
  const tools = toTools(body.tools);
  const call: ChatCall = {
    body,
    ctx,
    ...(streaming
      ? { emit: (message: Json) => write(chatLine(served, message)) }
      : {}),
    maxOutputTokens,
    served,
    signal: abortOnClose(res),
    ...(tools === undefined ? {} : { tools }),
  };
  const {
    error: failure,
    reply,
    retried,
  } = ctx.options.cloud === "claude"
    ? { ...(await planChat(call, messages)), retried: false }
    : await chatWithRetry(call, messages);
  const cost = settleCall(
    ctx,
    served,
    reservation.id,
    reply.tokens,
    reply.metadata
  );
  const ms = Date.now() - started;
  const failed =
    failure === undefined ? undefined : failureOf(ctx, served, failure);
  writeLog(ctx, {
    at: createdAt(),
    costUsd: cost,
    ...(failure === undefined ? {} : { error: errorName(failure) }),
    ...reply.tokens,
    model: served.name,
    ms,
    route: "chat",
    status: failed?.status ?? "ok",
    ...(retried ? { retried: true as const } : {}),
  });
  if (failed !== undefined) {
    // Before any line, a 500 that the provider reads. After one, a cut-off
    // stream, as when Ollama itself fails partway through a reply.
    sendError(res, 500, failed.message);
    return;
  }
  const done = {
    done: true,
    done_reason: doneReasonOf(reply.finish),
    eval_count: reply.tokens.outputTokens,
    eval_duration: ms * NS_PER_MS,
    prompt_eval_count: reply.tokens.inputTokens,
    total_duration: ms * NS_PER_MS,
  };
  if (streaming) {
    write(chatLine(served, {}, done));
    res.end();
    return;
  }
  sendJson(res, 200, {
    created_at: createdAt(),
    message: {
      content: reply.content,
      role: "assistant",
      ...(reply.thinking.length > 0 ? { thinking: reply.thinking } : {}),
      ...(reply.toolCalls.length > 0 ? { tool_calls: reply.toolCalls } : {}),
    },
    model: served.name,
    ...done,
  });
}

// ---------------------------------------------------------------------------
// Everything else goes to the pinned Ollama
// ---------------------------------------------------------------------------

function forward(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  body: Buffer,
  backend: { hostname: string; port: number }
): void {
  const upstream = http.request(
    {
      agent: false,
      headers: messageHeaders(req.rawHeaders),
      host: backend.hostname,
      method: req.method,
      path: req.url,
      port: backend.port,
    },
    (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.statusMessage, [
        ...messageHeaders(answer.rawHeaders),
        "connection",
        "close",
      ]);
      answer.pipe(res);
      answer.on("close", () => {
        if (!answer.complete) {
          res.destroy();
        }
      });
    }
  );
  upstream.on("error", () => {
    sendError(res, 502, "The cloud stand-in could not reach Ollama.");
  });
  res.on("close", () => {
    if (!res.writableFinished) {
      upstream.destroy();
    }
  });
  upstream.end(body);
}

async function tags(
  ctx: Context,
  res: http.ServerResponse,
  backend: { hostname: string; port: number }
): Promise<void> {
  let payload: Json;
  try {
    const response = await fetch(
      `http://${backend.hostname}:${backend.port}/api/tags`,
      { signal: AbortSignal.timeout(10_000) }
    );
    if (!response.ok) {
      sendError(res, response.status, "Ollama could not list its models.");
      return;
    }
    payload = recordOf(await response.json());
  } catch {
    sendError(res, 502, "The cloud stand-in could not reach Ollama.");
    return;
  }
  const local = (Array.isArray(payload.models) ? payload.models : []).filter(
    (entry: unknown) => !ctx.served.has(stringOf(recordOf(entry).name))
  );
  const cloud = [...ctx.served.values()].map((served) => ({
    details: {
      families: ["claude"],
      family: "claude",
      format: "cloud",
      parameter_size: "",
      quantization_level: "",
    },
    digest: served.digest,
    model: served.name,
    modified_at: ctx.startedAt,
    name: served.name,
    size: 0,
  }));
  sendJson(res, 200, { ...payload, models: [...local, ...cloud] });
}

function show(ctx: Context, res: http.ServerResponse): void {
  sendJson(res, 200, {
    capabilities: ["completion", "tools", "thinking"],
    details: { family: "claude", format: "cloud" },
    model_info: {},
    modified_at: ctx.startedAt,
    parameters: "",
    template: "",
  });
}

async function handle(
  ctx: Context,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  backend: { hostname: string; port: number }
): Promise<void> {
  const body = await readBody(req);
  if (body === undefined) {
    sendError(res, 413, "The request is too large.");
    return;
  }
  const path = pathOf(req.url);
  if (req.method === "GET" && path === "/api/tags") {
    await tags(ctx, res, backend);
    return;
  }
  if (
    req.method === "POST" &&
    (path === "/api/show" || path === "/api/generate" || path === "/api/chat")
  ) {
    const parsed = parseJson(body);
    const name = stringOf(parsed?.model) || stringOf(parsed?.name);
    const served = ctx.served.get(name);
    if (parsed !== undefined && served !== undefined) {
      if (path === "/api/show") {
        show(ctx, res);
      } else if (path === "/api/generate") {
        await cloudGenerate(ctx, res, parsed, served);
      } else {
        await cloudChat(ctx, res, parsed, served);
      }
      return;
    }
  }
  forward(req, res, body, backend);
}

function backendOf(host: string): { hostname: string; port: number } {
  const url = new URL(`http://${host}`);
  return { hostname: url.hostname, port: Number(url.port) };
}

/** Starts the stand-in on a free port on 127.0.0.1. */
export async function startCloudStandIn(
  options: CloudStandInOptions
): Promise<CloudStandIn> {
  if (options.cloud === "gateway" && options.languageModel === undefined) {
    throw new Error("The cloud stand-in needs an AI Gateway model.");
  }
  const served = new Map<string, Served>();
  for (const name of options.models) {
    const price = options.prices[name];
    if (price === undefined) {
      throw new Error(`The cloud stand-in has no price for ${name}.`);
    }
    const gatewayId = cloudGatewayId(name);
    served.set(name, {
      digest: standInDigest(options.cloud, gatewayId),
      gatewayId,
      name,
      price,
    });
  }
  const ctx: Context = {
    limited: { calls: 0 },
    options,
    served,
    startedAt: new Date().toISOString(),
    turns: new Map(),
  };
  const backend = backendOf(options.backendHost);
  const server = http.createServer((req, res) => {
    handle(ctx, req, res, backend).catch((error: unknown) => {
      sendError(res, 500, `The cloud stand-in failed: ${messageOf(error)}`);
    });
  });
  // Ollama, Sage, and Chat keep their own time limits. The stand-in adds none.
  server.requestTimeout = 0;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  const port =
    typeof address === "object" && address !== null ? address.port : 0;
  let stopped: Promise<void> | undefined;
  const stop = (): Promise<void> => {
    stopped ??= new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
      server.closeAllConnections();
    });
    return stopped;
  };
  return {
    host: `127.0.0.1:${port}`,
    limitedCalls: () => ctx.limited.calls,
    port,
    stop,
    url: `http://127.0.0.1:${port}/api`,
  };
}
