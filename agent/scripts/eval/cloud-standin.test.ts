import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import http, { createServer, type Server } from "node:http";
import { join } from "node:path";
import test from "node:test";

import type {
  LanguageModelV4CallOptions,
  LanguageModelV4StreamPart,
} from "@ai-sdk/provider";
import {
  generateText,
  jsonSchema,
  type ModelMessage,
  simulateReadableStream,
  streamText,
  tool,
} from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { createOllama } from "ollama-ai-provider-v2";

import { assertLocalModel } from "../../agent/lib/local-models.ts";
import { ClaudePlanLimitError } from "../../evals/lib/claude-cli.ts";
import { planLimitReached } from "../../evals/lib/claude-plan.ts";
import {
  LEDGER_FILE,
  reserve,
  settle,
  totals,
} from "../../evals/lib/ledger.ts";
import {
  type CloudStandInOptions,
  fitToSchema,
  type PlanModelInput,
  STANDIN_LOG_NAME,
  type StandInLogLine,
  schemaForClaude,
  standInDigest,
  standInSpend,
  startCloudStandIn,
  toModelMessages,
  withoutThinking,
} from "./cloud-standin.ts";
import { PLAN_DREAM_SYSTEM } from "./cloud-standin-plan.ts";
import { checkModels, unloadModel, warmUpModel } from "./ollama.ts";
import { tempDir } from "./test-fixtures.ts";

const HAIKU = "claude-haiku-5-5";
const HAIKU_GATEWAY = "anthropic/claude-haiku-5.5";
const capPattern = /spending cap/u;
const failedPattern = /claude-haiku-5-5 failed: boom/u;
const limitPattern = /claude-haiku-5-5 was not called: Claude usage limit/u;
const gatewayModelPattern = /needs an AI Gateway model/u;
const rolePattern = /role the stand-in does not know/u;

// ---------------------------------------------------------------------------
// A fake pinned Ollama and a mock Haiku
// ---------------------------------------------------------------------------

interface Seen {
  embed: string[];
  generate: Record<string, unknown>[];
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(
        typeof address === "object" && address !== null ? address.port : 0
      );
    });
  });
}

async function fakeOllama(
  t: test.TestContext
): Promise<{ host: string; seen: Seen }> {
  const seen: Seen = { embed: [], generate: [] };
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const body = text.length > 0 ? JSON.parse(text) : {};
      res.setHeader("content-type", "application/json");
      if (req.url === "/api/version") {
        res.end('{"version":"0.0.0"}');
      } else if (req.url === "/api/tags") {
        res.end(
          JSON.stringify({
            models: [
              { digest: "abc", model: "qwen:9b", name: "qwen:9b", size: 9 },
              { digest: "def", model: "embed:1", name: "embed:1", size: 1 },
            ],
          })
        );
      } else if (req.url === "/api/show") {
        const capabilities: Record<string, string[]> = {
          "embed:1": ["embedding"],
          "qwen:9b": ["completion", "tools", "thinking"],
        };
        const found = capabilities[body.model as string];
        res.statusCode = found === undefined ? 404 : 200;
        res.end(
          JSON.stringify(
            found === undefined
              ? { error: "not found" }
              : { capabilities: found }
          )
        );
      } else if (req.url === "/api/generate") {
        seen.generate.push(body);
        res.end('{"response":"local","done":true}');
      } else if (req.url === "/api/embed") {
        seen.embed.push(text);
        res.end('{"embeddings":[[0.5]]}');
      } else {
        res.statusCode = 404;
        res.end("{}");
      }
    });
  });
  const port = await listen(server);
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return { host: `127.0.0.1:${port}`, seen };
}

function usage(input: number, output: number) {
  return {
    inputTokens: {
      cacheRead: undefined,
      cacheWrite: undefined,
      noCache: input,
      total: input,
    },
    outputTokens: { reasoning: undefined, text: output, total: output },
  };
}

function streamOf(parts: LanguageModelV4StreamPart[]) {
  return {
    stream: simulateReadableStream({
      chunkDelayInMs: null,
      chunks: parts,
      initialDelayInMs: null,
    }),
  };
}

async function standIn(
  t: test.TestContext,
  model: MockLanguageModelV4,
  overrides: Partial<CloudStandInOptions> = {}
) {
  const dir = tempDir(t);
  const backend = await fakeOllama(t);
  const logFile = join(dir, STANDIN_LOG_NAME);
  const ids: string[] = [];
  const started = await startCloudStandIn({
    backendHost: backend.host,
    capUsd: 5,
    cloud: "gateway",
    languageModel: (id) => {
      ids.push(id);
      return model;
    },
    logFile,
    models: [HAIKU],
    prices: { [HAIKU]: { inputPerM: 0.1, outputPerM: 0.5 } },
    runDir: dir,
    sweepId: "test-sweep",
    ...overrides,
  });
  t.after(() => started.stop());
  return { backend, dir, ids, logFile, standIn: started };
}

function logLines(file: string): StandInLogLine[] {
  return readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as StandInLogLine);
}

/** A request the way Sage's Zig client sends one: one connection, closed after. */
function zigRequest(
  host: string,
  path: string,
  body: unknown
): Promise<{
  body: string;
  headers: http.IncomingHttpHeaders;
  status: number;
}> {
  const [hostname, port] = host.split(":");
  const text = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        agent: false,
        headers: {
          connection: "close",
          "content-length": Buffer.byteLength(text),
          "content-type": "application/json",
        },
        host: hostname,
        method: "POST",
        path,
        port: Number(port),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            body: Buffer.concat(chunks).toString("utf8"),
            headers: res.headers,
            status: res.statusCode ?? 0,
          });
        });
      }
    );
    req.on("error", reject);
    req.end(text);
  });
}

const namesSchema = {
  properties: {
    names: {
      items: {
        properties: {
          also: { items: { type: "string" }, maxItems: 1, type: "array" },
          kind: { enum: ["person", "place"], type: "string" },
          name: { type: "string" },
        },
        required: ["name", "kind", "also"],
        type: "object",
      },
      maxItems: 2,
      type: "array",
    },
  },
  required: ["names"],
  type: "object",
};

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

test("standInSpend sums the log by model, and gives every named model an entry", (t) => {
  const dir = tempDir(t);
  const log = join(dir, STANDIN_LOG_NAME);
  assert.deepEqual(standInSpend(log, ["claude-haiku-5-5"]), {
    "claude-haiku-5-5": 0,
  });
  writeFileSync(
    log,
    [
      JSON.stringify({ costUsd: 0.25, model: "claude-haiku-5-5" }),
      "{cut short",
      "",
      JSON.stringify({ costUsd: 0.5, model: "claude-haiku-5-5" }),
      JSON.stringify({ costUsd: -1, model: "claude-haiku-5-5" }),
      JSON.stringify({ costUsd: 0.1, model: "other" }),
    ].join("\n")
  );
  assert.deepEqual(standInSpend(log, ["claude-haiku-5-5", "unused"]), {
    "claude-haiku-5-5": 0.75,
    other: 0.1,
    unused: 0,
  });
});

test("schemaForClaude closes every object and drops the size keywords", () => {
  assert.deepEqual(schemaForClaude(namesSchema), {
    additionalProperties: false,
    properties: {
      names: {
        items: {
          additionalProperties: false,
          properties: {
            also: { items: { type: "string" }, type: "array" },
            kind: { enum: ["person", "place"], type: "string" },
            name: { type: "string" },
          },
          required: ["name", "kind", "also"],
          type: "object",
        },
        type: "array",
      },
    },
    required: ["names"],
    type: "object",
  });
  // The original is untouched, because fitToSchema still reads its maxItems.
  assert.equal(namesSchema.properties.names.maxItems, 2);
});

test("fitToSchema cuts each array to its maxItems and keeps the rest", () => {
  assert.deepEqual(
    fitToSchema(
      {
        extra: 1,
        names: [
          { also: ["a", "b"], kind: "person", name: "Ana" },
          { also: [], kind: "place", name: "Oslo" },
          { also: [], kind: "person", name: "Cut" },
        ],
      },
      namesSchema
    ),
    {
      extra: 1,
      names: [
        { also: ["a"], kind: "person", name: "Ana" },
        { also: [], kind: "place", name: "Oslo" },
      ],
    }
  );
  assert.equal(fitToSchema("text", namesSchema), "text");
});

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

test("toModelMessages names each tool result from its call, by id or by order", () => {
  const messages = toModelMessages(
    [
      { content: "Be kind.", role: "system" },
      { content: "Hi", role: "user" },
      {
        content: "",
        role: "assistant",
        tool_calls: [
          { function: { arguments: { q: "a" }, name: "search" }, id: "c1" },
          { function: { arguments: '{"d":"2026-12-01"}', name: "read_day" } },
        ],
      },
      { content: "found a", role: "tool", tool_call_id: "c1" },
      { content: "the day", role: "tool" },
      { content: "", role: "user" },
    ],
    new Map()
  );
  assert.deepEqual(messages, [
    { content: "Be kind.", role: "system" },
    { content: "Hi", role: "user" },
    {
      content: [
        {
          input: { q: "a" },
          toolCallId: "c1",
          toolName: "search",
          type: "tool-call",
        },
        {
          input: { d: "2026-12-01" },
          toolCallId: "call_2_1",
          toolName: "read_day",
          type: "tool-call",
        },
      ],
      role: "assistant",
    },
    {
      content: [
        {
          output: { type: "text", value: "found a" },
          toolCallId: "c1",
          toolName: "search",
          type: "tool-result",
        },
        {
          output: { type: "text", value: "the day" },
          toolCallId: "call_2_1",
          toolName: "read_day",
          type: "tool-result",
        },
      ],
      role: "tool",
    },
  ]);
});

test("toModelMessages sends a remembered turn back only after the last user message", () => {
  const remembered: ModelMessage = {
    content: [
      {
        providerOptions: { anthropic: { signature: "sig" } },
        text: "thinking",
        type: "reasoning",
      },
      { input: {}, toolCallId: "c1", toolName: "search", type: "tool-call" },
    ],
    role: "assistant",
  };
  const turns = new Map([["c1", remembered]]);
  const turn = {
    content: "",
    role: "assistant",
    tool_calls: [{ function: { arguments: {}, name: "search" }, id: "c1" }],
  };
  const result = { content: "x", role: "tool", tool_call_id: "c1" };
  const current = toModelMessages(
    [{ content: "Hi", role: "user" }, turn, result],
    turns
  );
  assert.equal(current[1], remembered);
  const earlier = toModelMessages(
    [
      { content: "Hi", role: "user" },
      turn,
      result,
      { content: "And?", role: "user" },
    ],
    turns
  );
  assert.notEqual(earlier[1], remembered);
  assert.deepEqual(earlier[1], {
    content: [
      { input: {}, toolCallId: "c1", toolName: "search", type: "tool-call" },
    ],
    role: "assistant",
  });
  assert.throws(
    () => toModelMessages([{ content: "x", role: "boss" }], turns),
    rolePattern
  );
});

test("withoutThinking drops reasoning parts and says whether it dropped any", () => {
  const messages: ModelMessage[] = [
    { content: "Hi", role: "user" },
    {
      content: [
        { text: "hmm", type: "reasoning" },
        { text: "Hello", type: "text" },
      ],
      role: "assistant",
    },
    {
      content: [{ text: "only thinking", type: "reasoning" }],
      role: "assistant",
    },
  ];
  assert.deepEqual(withoutThinking(messages), {
    dropped: true,
    messages: [
      { content: "Hi", role: "user" },
      { content: [{ text: "Hello", type: "text" }], role: "assistant" },
    ],
  });
  assert.equal(withoutThinking([messages[0] as ModelMessage]).dropped, false);
});

// ---------------------------------------------------------------------------
// Models, load, and unload
// ---------------------------------------------------------------------------

test("tags lists the cloud model as pulled, after the backend's models", async (t) => {
  const { standIn: started } = await standIn(t, new MockLanguageModelV4());
  const response = await fetch(`${started.url}/tags`);
  const tags = (await response.json()) as {
    models: Record<string, unknown>[];
  };
  assert.deepEqual(
    tags.models.map((entry) => entry.name),
    ["qwen:9b", "embed:1", HAIKU]
  );
  const haiku = tags.models[2] as Record<string, unknown>;
  assert.equal(haiku.digest, standInDigest("gateway", HAIKU_GATEWAY));
  assert.equal(haiku.size, 0);
  assert.equal("remote_host" in haiku, false);
  assert.equal(response.headers.get("connection"), "close");
  // Chat's own check lets it through, as it would a pulled model.
  await assertLocalModel(started.url, HAIKU);
  await assertLocalModel(started.url, "qwen:9b");
});

test("the digest changes with the backend and the gateway id", () => {
  assert.notEqual(
    standInDigest("gateway", HAIKU_GATEWAY),
    standInDigest("gateway", "anthropic/x")
  );
  assert.notEqual(
    standInDigest("gateway", HAIKU_GATEWAY),
    standInDigest("claude", HAIKU_GATEWAY)
  );
  assert.equal(
    standInDigest("claude", HAIKU_GATEWAY),
    standInDigest("claude", HAIKU_GATEWAY)
  );
});

test("the runner's model check passes the cloud model in every role", async (t) => {
  const { standIn: started } = await standIn(t, new MockLanguageModelV4());
  const check = await checkModels(started.host, {
    chat: [HAIKU, "qwen:9b"],
    embed: ["embed:1"],
    summary: [HAIKU],
  });
  assert.deepEqual(check, { cannotThink: [], missing: [], problems: [] });
});

test("load and unload answer at once and never reach the backend or the model", async (t) => {
  const model = new MockLanguageModelV4();
  const { backend, ids, standIn: started } = await standIn(t, model);
  await warmUpModel(started.host, HAIKU, 8192);
  await unloadModel(started.host, HAIKU);
  const chatLoad = await fetch(`${started.url}/chat`, {
    body: JSON.stringify({ keep_alive: 0, messages: [], model: HAIKU }),
    method: "POST",
  });
  assert.equal(
    ((await chatLoad.json()) as Record<string, unknown>).done_reason,
    "unload"
  );
  assert.deepEqual(backend.seen.generate, []);
  assert.deepEqual(ids, []);
  // A local model's load still goes to Ollama.
  await warmUpModel(started.host, "qwen:9b", 8192);
  assert.equal(backend.seen.generate.length, 1);
});

test("everything else passes through to Ollama unchanged", async (t) => {
  const { backend, standIn: started } = await standIn(
    t,
    new MockLanguageModelV4()
  );
  const version = await fetch(`${started.url}/version`);
  assert.deepEqual(await version.json(), { version: "0.0.0" });
  const body = JSON.stringify({ input: ["a"], model: "embed:1" });
  const embed = await zigRequest(started.host, "/api/embed", JSON.parse(body));
  assert.equal(embed.status, 200);
  assert.equal(embed.headers.connection, "close");
  assert.deepEqual(backend.seen.embed, [body]);
  const local = await zigRequest(started.host, "/api/generate", {
    model: "qwen:9b",
    prompt: "Hi",
    stream: false,
  });
  assert.deepEqual(JSON.parse(local.body), { done: true, response: "local" });
  assert.equal(backend.seen.generate.length, 1);
});

// ---------------------------------------------------------------------------
// Dream
// ---------------------------------------------------------------------------

test("a Dream call with a schema is held to it, without sampling settings", async (t) => {
  const model = new MockLanguageModelV4({
    doGenerate: () =>
      Promise.resolve({
        content: [
          {
            text: JSON.stringify({
              names: [
                { also: ["Annie", "An"], kind: "person", name: "Ana" },
                { also: [], kind: "place", name: "Oslo" },
                { also: [], kind: "person", name: "Cut" },
              ],
            }),
            type: "text" as const,
          },
        ],
        finishReason: { raw: "end_turn", unified: "stop" as const },
        providerMetadata: { gateway: { cost: "0.0021" } },
        usage: usage(900, 60),
        warnings: [],
      }),
  });
  const { dir, ids, logFile, standIn: started } = await standIn(t, model);
  const reply = await zigRequest(started.host, "/api/generate", {
    format: namesSchema,
    model: HAIKU,
    options: { num_ctx: 8192, num_predict: 1024, seed: 42, temperature: 0 },
    prompt: "List the names in this made-up text.",
    stream: false,
    think: false,
  });
  assert.equal(reply.status, 200);
  assert.equal(reply.headers.connection, "close");
  const body = JSON.parse(reply.body) as Record<string, unknown>;
  assert.deepEqual(JSON.parse(body.response as string), {
    names: [
      { also: ["Annie"], kind: "person", name: "Ana" },
      { also: [], kind: "place", name: "Oslo" },
    ],
  });
  assert.equal(body.done, true);
  assert.equal(body.done_reason, "stop");
  assert.equal(body.prompt_eval_count, 900);
  assert.equal(body.eval_count, 60);
  assert.deepEqual(ids, [HAIKU_GATEWAY]);

  const call = model.doGenerateCalls[0] as LanguageModelV4CallOptions;
  assert.equal(call.temperature, undefined);
  assert.equal(call.seed, undefined);
  assert.equal(call.maxOutputTokens, 1024);
  assert.equal(call.reasoning, "none");
  assert.deepEqual(call.responseFormat, {
    schema: schemaForClaude(namesSchema),
    type: "json",
  });
  assert.deepEqual(call.providerOptions, {
    gateway: {
      caching: "auto",
      tags: ["sage-eval", "cloud-standin", "test-sweep"],
    },
  });

  // The gateway's own cost is what the ledger and the log keep.
  assert.deepEqual(totals(dir).byModel[HAIKU_GATEWAY], {
    calls: 1,
    spentUsd: 0.0021,
  });
  const [line] = logLines(logFile);
  assert.equal(line?.status, "ok");
  assert.equal(line?.route, "generate");
  assert.equal(line?.costUsd, 0.0021);
  assert.equal(line?.inputTokens, 900);
  assert.equal(readFileSync(logFile, "utf8").includes("made-up"), false);
  assert.equal(readFileSync(logFile, "utf8").includes("Oslo"), false);
});

test("a Dream call without a schema returns the text, with the system prompt", async (t) => {
  const model = new MockLanguageModelV4({
    doGenerate: () =>
      Promise.resolve({
        content: [{ text: "A short summary.", type: "text" as const }],
        finishReason: { raw: "max_tokens", unified: "length" as const },
        usage: usage(100, 10),
        warnings: [],
      }),
  });
  const { standIn: started } = await standIn(t, model);
  const reply = await zigRequest(started.host, "/api/generate", {
    model: HAIKU,
    prompt: "Summarize.",
    stream: false,
    system: "You summarize.",
  });
  const body = JSON.parse(reply.body) as Record<string, unknown>;
  assert.equal(body.response, "A short summary.");
  assert.equal(body.done_reason, "length");
  const call = model.doGenerateCalls[0] as LanguageModelV4CallOptions;
  assert.equal(call.responseFormat?.type ?? "text", "text");
  assert.equal(call.maxOutputTokens, 4096);
  assert.equal(call.reasoning, "provider-default");
  assert.deepEqual(call.prompt[0], {
    content: "You summarize.",
    role: "system",
  });
});

test("a Dream reply that misses the schema comes back as written", async (t) => {
  const model = new MockLanguageModelV4({
    doGenerate: () =>
      Promise.resolve({
        content: [{ text: "not json", type: "text" as const }],
        finishReason: { raw: "end_turn", unified: "stop" as const },
        usage: usage(100, 5),
        warnings: [],
      }),
  });
  const { standIn: started } = await standIn(t, model);
  const reply = await zigRequest(started.host, "/api/generate", {
    format: namesSchema,
    model: HAIKU,
    prompt: "List.",
    stream: false,
  });
  assert.equal(reply.status, 200);
  assert.equal(
    (JSON.parse(reply.body) as Record<string, unknown>).response,
    "not json"
  );
});

test("a failed call is a 500 in the shape Ollama's clients read", async (t) => {
  const model = new MockLanguageModelV4({
    doGenerate: () => Promise.reject(new Error("boom")),
    doStream: () => Promise.reject(new Error("boom")),
  });
  const { dir, logFile, standIn: started } = await standIn(t, model);
  const dream = await zigRequest(started.host, "/api/generate", {
    model: HAIKU,
    prompt: "Summarize.",
    stream: false,
  });
  assert.equal(dream.status, 500);
  assert.match(
    (JSON.parse(dream.body) as { error: { message: string } }).error.message,
    failedPattern
  );
  const chat = await fetch(`${started.url}/chat`, {
    body: JSON.stringify({
      messages: [{ content: "Hi", role: "user" }],
      model: HAIKU,
    }),
    method: "POST",
  });
  assert.equal(chat.status, 500);
  assert.match(
    ((await chat.json()) as { error: { message: string } }).error.message,
    failedPattern
  );
  assert.deepEqual(
    logLines(logFile).map((line) => [line.route, line.status, line.error]),
    [
      ["generate", "error", "Error"],
      ["chat", "error", "Error"],
    ]
  );
  // Both reservations settled at nothing, so the cap is free again.
  assert.equal(totals(dir).reservedUsd, 0);
});

// ---------------------------------------------------------------------------
// Spending
// ---------------------------------------------------------------------------

test("a call past the cap is refused before it reaches the model", async (t) => {
  const model = new MockLanguageModelV4();
  const {
    dir,
    ids,
    logFile,
    standIn: started,
  } = await standIn(t, model, {
    capUsd: 0,
  });
  const reply = await zigRequest(started.host, "/api/generate", {
    model: HAIKU,
    prompt: "Summarize.",
    stream: false,
  });
  assert.equal(reply.status, 500);
  assert.match(reply.body, capPattern);
  assert.deepEqual(ids, []);
  assert.equal(logLines(logFile)[0]?.status, "refused");
  assert.throws(() => readFileSync(join(dir, LEDGER_FILE)));
});

test("on AI Gateway the cap counts the judge's spending too, and on the plan there is no cap", async (t) => {
  const model = (): MockLanguageModelV4 =>
    new MockLanguageModelV4({
      doGenerate: () =>
        Promise.resolve({
          content: [{ text: "ok", type: "text" as const }],
          finishReason: { raw: "end_turn", unified: "stop" as const },
          usage: usage(10, 1),
          warnings: [],
        }),
    });
  const judgeSpent = (dir: string): void => {
    const judge = reserve(dir, 100, {
      estimateUsd: 2,
      label: "judge",
      model: "judge-model",
    });
    assert.ok(judge.ok);
    settle(dir, judge.id, {
      costUsd: 2,
      inputTokens: 1,
      model: "judge-model",
      outputTokens: 1,
    });
  };
  const send = (host: string) =>
    zigRequest(host, "/api/generate", {
      model: HAIKU,
      prompt: "Summarize.",
      stream: false,
    });

  const gateway = await standIn(t, model(), { capUsd: 1 });
  judgeSpent(gateway.dir);
  assert.equal((await send(gateway.standIn.host)).status, 500);

  const plan = await standIn(t, model(), {
    capUsd: 0,
    claudeSlots: 1,
    cloud: "claude",
    planModel: () => model(),
  });
  judgeSpent(plan.dir);
  assert.equal((await send(plan.standIn.host)).status, 200);
  assert.equal(Object.hasOwn(totals(plan.dir).byModel, HAIKU_GATEWAY), true);
  assert.deepEqual(plan.ids, []);
});

// ---------------------------------------------------------------------------
// Chat, through the provider Chat uses
// ---------------------------------------------------------------------------

const searchTool = {
  search_journal: tool({
    description: "Search the journal.",
    inputSchema: jsonSchema<{ query: string }>({
      properties: { query: { type: "string" } },
      required: ["query"],
      type: "object",
    }),
  }),
};

test("Chat streams thinking, text, and a tool call, and its thinking goes back signed", async (t) => {
  const steps: LanguageModelV4StreamPart[][] = [
    [
      { type: "stream-start", warnings: [] },
      { id: "r1", type: "reasoning-start" },
      { delta: "Look it up.", id: "r1", type: "reasoning-delta" },
      {
        id: "r1",
        providerMetadata: { anthropic: { signature: "sig-1" } },
        type: "reasoning-end",
      },
      { id: "t1", type: "text-start" },
      { delta: "Let me check.", id: "t1", type: "text-delta" },
      { id: "t1", type: "text-end" },
      {
        input: '{"query":"garden"}',
        toolCallId: "toolu_1",
        toolName: "search_journal",
        type: "tool-call",
      },
      {
        finishReason: { raw: "tool_use", unified: "tool-calls" },
        providerMetadata: { gateway: { cost: "0.0005" } },
        type: "finish",
        usage: usage(1200, 80),
      },
    ],
    [
      { type: "stream-start", warnings: [] },
      { id: "t2", type: "text-start" },
      { delta: "You planted tomatoes.", id: "t2", type: "text-delta" },
      { id: "t2", type: "text-end" },
      {
        finishReason: { raw: "end_turn", unified: "stop" },
        type: "finish",
        usage: usage(1400, 20),
      },
    ],
  ];
  const calls: LanguageModelV4CallOptions[] = [];
  const model = new MockLanguageModelV4({
    doStream: (options) => {
      calls.push(options);
      return Promise.resolve(streamOf(steps[calls.length - 1] ?? []));
    },
  });
  const { logFile, standIn: started } = await standIn(t, model);
  const ollama = createOllama({ baseURL: started.url });

  const user: ModelMessage = { content: "What did I plant?", role: "user" };
  const first = streamText({
    instructions: "You are a test.",
    messages: [user],
    model: ollama(HAIKU),
    providerOptions: { ollama: { options: { num_ctx: 32_768 }, think: true } },
    tools: searchTool,
  });
  assert.equal(await first.text, "Let me check.");
  assert.equal(await first.reasoningText, "Look it up.");
  const toolCalls = await first.toolCalls;
  assert.deepEqual(
    toolCalls.map((call) => [call.toolCallId, call.toolName, call.input]),
    [["toolu_1", "search_journal", { query: "garden" }]]
  );
  const firstUsage = await first.totalUsage;
  assert.equal(firstUsage.inputTokens, 1200);
  assert.equal(firstUsage.outputTokens, 80);

  const firstCall = calls[0] as LanguageModelV4CallOptions;
  assert.equal(firstCall.reasoning, "provider-default");
  assert.deepEqual(JSON.parse(JSON.stringify(firstCall.prompt)), [
    { content: "You are a test.", role: "system" },
    { content: [{ text: "What did I plant?", type: "text" }], role: "user" },
  ]);
  assert.deepEqual(
    firstCall.tools?.map((item) => item.name),
    ["search_journal"]
  );

  const second = streamText({
    instructions: "You are a test.",
    messages: [
      user,
      ...(await first.response).messages,
      {
        content: [
          {
            output: { type: "text", value: "You planted tomatoes in May." },
            toolCallId: "toolu_1",
            toolName: "search_journal",
            type: "tool-result",
          },
        ],
        role: "tool",
      },
    ],
    model: ollama(HAIKU),
    providerOptions: { ollama: { think: true } },
    tools: searchTool,
  });
  assert.equal(await second.text, "You planted tomatoes.");

  const secondCall = calls[1] as LanguageModelV4CallOptions;
  const assistant = secondCall.prompt.find(
    (message) => message.role === "assistant"
  );
  assert.ok(assistant !== undefined && Array.isArray(assistant.content));
  assert.deepEqual(
    assistant.content.map((part) => part.type),
    ["reasoning", "text", "tool-call"]
  );
  const [reasoning] = assistant.content;
  assert.deepEqual(reasoning?.providerOptions, {
    anthropic: { signature: "sig-1" },
  });
  const toolMessage = secondCall.prompt.find(
    (message) => message.role === "tool"
  );
  assert.deepEqual(JSON.parse(JSON.stringify(toolMessage?.content)), [
    {
      output: { type: "text", value: "You planted tomatoes in May." },
      toolCallId: "toolu_1",
      toolName: "search_journal",
      type: "tool-result",
    },
  ]);

  const lines = logLines(logFile);
  assert.deepEqual(
    lines.map((line) => [line.route, line.status, line.inputTokens]),
    [
      ["chat", "ok", 1200],
      ["chat", "ok", 1400],
    ]
  );
  assert.equal(lines[0]?.costUsd, 0.0005);
  const log = readFileSync(logFile, "utf8");
  for (const text of ["plant", "tomatoes", "Look it up", "garden"]) {
    assert.equal(log.includes(text), false, text);
  }
});

function hasThinking(prompt: LanguageModelV4CallOptions["prompt"]): boolean {
  return prompt.some(
    (message) =>
      message.role === "assistant" &&
      message.content.some((part) => part.type === "reasoning")
  );
}

test("Chat sends a turn again without its thinking when Anthropic refuses it", async (t) => {
  const calls: LanguageModelV4CallOptions[] = [];
  const model = new MockLanguageModelV4({
    doStream: (options) => {
      calls.push(options);
      if (calls.length === 1) {
        return Promise.resolve(
          streamOf([
            { type: "stream-start", warnings: [] },
            { id: "r", type: "reasoning-start" },
            { delta: "hm", id: "r", type: "reasoning-delta" },
            { id: "r", type: "reasoning-end" },
            {
              input: "{}",
              toolCallId: "toolu_9",
              toolName: "search_journal",
              type: "tool-call",
            },
            {
              finishReason: { raw: "tool_use", unified: "tool-calls" },
              type: "finish",
              usage: usage(40, 4),
            },
          ])
        );
      }
      if (hasThinking(options.prompt)) {
        return Promise.reject(
          new Error(
            "messages.1.content.0: Invalid `signature` in `thinking` block."
          )
        );
      }
      return Promise.resolve(
        streamOf([
          { type: "stream-start", warnings: [] },
          { id: "t", type: "text-start" },
          { delta: "Done.", id: "t", type: "text-delta" },
          { id: "t", type: "text-end" },
          {
            finishReason: { raw: "end_turn", unified: "stop" },
            type: "finish",
            usage: usage(50, 2),
          },
        ])
      );
    },
  });
  const { logFile, standIn: started } = await standIn(t, model);
  const ollama = createOllama({ baseURL: started.url });
  const user: ModelMessage = { content: "Hi", role: "user" };
  const opening = streamText({
    messages: [user],
    model: ollama(HAIKU),
    tools: searchTool,
  });
  await opening.consumeStream();
  const next = streamText({
    messages: [
      user,
      ...(await opening.response).messages,
      {
        content: [
          {
            output: { type: "text", value: "nothing" },
            toolCallId: "toolu_9",
            toolName: "search_journal",
            type: "tool-result",
          },
        ],
        role: "tool",
      },
    ],
    model: ollama(HAIKU),
    tools: searchTool,
  });
  assert.equal(await next.text, "Done.");
  assert.equal(calls.length, 3);
  assert.equal(
    hasThinking((calls[1] as LanguageModelV4CallOptions).prompt),
    true
  );
  assert.equal(
    hasThinking((calls[2] as LanguageModelV4CallOptions).prompt),
    false
  );
  const last = logLines(logFile).at(-1);
  assert.equal(last?.status, "ok");
  assert.equal(last?.retried, true);
});

test("Chat without streaming gets one reply with the whole message", async (t) => {
  const model = new MockLanguageModelV4({
    doStream: () =>
      Promise.resolve(
        streamOf([
          { type: "stream-start", warnings: [] },
          { id: "r", type: "reasoning-start" },
          { delta: "short", id: "r", type: "reasoning-delta" },
          { id: "r", type: "reasoning-end" },
          { id: "t", type: "text-start" },
          { delta: "A summary.", id: "t", type: "text-delta" },
          { id: "t", type: "text-end" },
          {
            finishReason: { raw: "end_turn", unified: "stop" },
            type: "finish",
            usage: usage(300, 30),
          },
        ])
      ),
  });
  const { standIn: started } = await standIn(t, model);
  const ollama = createOllama({ baseURL: started.url });
  const result = await generateText({
    model: ollama(HAIKU),
    prompt: "Summarize the chat so far.",
  });
  assert.equal(result.text, "A summary.");
  assert.equal(result.reasoningText, "short");
  assert.equal(result.usage.inputTokens, 300);
});

// ---------------------------------------------------------------------------
// On the Claude plan
// ---------------------------------------------------------------------------

interface PlanSeen {
  calls: LanguageModelV4CallOptions[];
  inputs: PlanModelInput[];
}

/** A plan model that answers with each of `answers` in turn, as `claude -p` would. */
function planMock(answers: readonly string[], seen: PlanSeen) {
  return (input: PlanModelInput) => {
    seen.inputs.push(input);
    return new MockLanguageModelV4({
      doGenerate: (options) => {
        seen.calls.push(options);
        return Promise.resolve({
          content: [
            {
              text: answers[seen.calls.length - 1] ?? "",
              type: "text" as const,
            },
          ],
          finishReason: { raw: "success", unified: "stop" as const },
          providerMetadata: { claude: { costUsd: 0.002 } },
          usage: usage(900, 40),
          warnings: [],
        });
      },
    });
  };
}

function planStandIn(
  t: test.TestContext,
  answers: readonly string[],
  seen: PlanSeen
) {
  return standIn(t, new MockLanguageModelV4(), {
    claudeSlots: 1,
    cloud: "claude",
    planModel: planMock(answers, seen),
  });
}

function userText(call: LanguageModelV4CallOptions | undefined): string {
  const user = call?.prompt.find((message) => message.role === "user");
  const part = Array.isArray(user?.content) ? user.content[0] : undefined;
  return part?.type === "text" ? part.text : "";
}

test("on the plan, Dream gets a system prompt, its format as the schema, and low effort for thinking off", async (t) => {
  const seen: PlanSeen = { calls: [], inputs: [] };
  const {
    dir,
    ids,
    logFile,
    standIn: started,
  } = await planStandIn(
    t,
    ['{"tags":["a","b","c"],"title":"A walk"}', "A plain summary."],
    seen
  );
  const format = {
    properties: {
      tags: { items: { type: "string" }, maxItems: 2, type: "array" },
      title: { type: "string" },
    },
    required: ["title", "tags"],
    type: "object",
  };
  const titled = await zigRequest(started.host, "/api/generate", {
    format,
    model: HAIKU,
    options: { num_predict: 64, temperature: 0.2 },
    prompt: "Title this.",
    stream: false,
    think: false,
  });
  assert.equal(titled.status, 200);
  const body = JSON.parse(titled.body) as Record<string, unknown>;
  assert.deepEqual(JSON.parse(body.response as string), {
    tags: ["a", "b"],
    title: "A walk",
  });
  assert.equal(body.prompt_eval_count, 900);
  const summary = await zigRequest(started.host, "/api/generate", {
    model: HAIKU,
    prompt: "Summarize this.",
    stream: false,
    system: "You summarize.",
    think: true,
  });
  assert.equal(
    (JSON.parse(summary.body) as Record<string, unknown>).response,
    "A plain summary."
  );

  assert.deepEqual(seen.inputs, [
    { effort: "low", model: HAIKU },
    { model: HAIKU },
  ]);
  const [first, second] = seen.calls;
  assert.deepEqual(JSON.parse(JSON.stringify(first?.prompt)), [
    { content: PLAN_DREAM_SYSTEM, role: "system" },
    { content: [{ text: "Title this.", type: "text" }], role: "user" },
  ]);
  assert.equal(first?.responseFormat?.type, "json");
  // Thinking counts toward the cap on the plan, so Dream's cap is not passed.
  assert.equal(first?.maxOutputTokens, undefined);
  assert.equal(first?.temperature, undefined);
  assert.equal(second?.prompt[0]?.content, "You summarize.");
  assert.notEqual(second?.responseFormat?.type, "json");

  assert.deepEqual(ids, []);
  assert.deepEqual(
    logLines(logFile).map((line) => [line.route, line.status, line.costUsd]),
    [
      ["generate", "ok", 0.002],
      ["generate", "ok", 0.002],
    ]
  );
  assert.equal(totals(dir).byModel[HAIKU_GATEWAY].calls, 2);
  assert.equal(started.limitedCalls(), 0);
});

test("on the plan, Chat sends a transcript and its JSON answer comes back as tool calls", async (t) => {
  const seen: PlanSeen = { calls: [], inputs: [] };
  const { logFile, standIn: started } = await planStandIn(
    t,
    [
      JSON.stringify({
        reply: "Let me check.",
        toolCalls: [
          { arguments: { query: "garden" }, name: "search_journal" },
          { arguments: {}, name: "not_offered" },
        ],
      }),
      JSON.stringify({ reply: "You planted tomatoes." }),
    ],
    seen
  );
  const ollama = createOllama({ baseURL: started.url });
  const user: ModelMessage = { content: "What did I plant?", role: "user" };
  const first = streamText({
    instructions: "You are a test.",
    messages: [user],
    model: ollama(HAIKU),
    providerOptions: { ollama: { think: false } },
    tools: searchTool,
  });
  assert.equal(await first.text, "Let me check.");
  const toolCalls = await first.toolCalls;
  assert.deepEqual(
    toolCalls.map((call) => [call.toolName, call.input]),
    [["search_journal", { query: "garden" }]]
  );
  assert.equal(await first.finishReason, "tool-calls");
  const [search] = toolCalls;
  const second = streamText({
    instructions: "You are a test.",
    messages: [
      user,
      ...(await first.response).messages,
      {
        content: [
          {
            output: { type: "text", value: "You planted tomatoes in May." },
            toolCallId: search?.toolCallId ?? "",
            toolName: "search_journal",
            type: "tool-result",
          },
        ],
        role: "tool",
      },
    ],
    model: ollama(HAIKU),
    providerOptions: { ollama: { think: true } },
    tools: searchTool,
  });
  assert.equal(await second.text, "You planted tomatoes.");
  assert.deepEqual(await second.toolCalls, []);
  assert.equal((await second.totalUsage).inputTokens, 900);

  assert.deepEqual(seen.inputs, [
    { effort: "low", model: HAIKU },
    { model: HAIKU },
  ]);
  const [firstCall, secondCall] = seen.calls;
  // One system prompt and one user message, the way `claude -p` takes them.
  assert.deepEqual(
    firstCall?.prompt.map((message) => message.role),
    ["system", "user"]
  );
  const system = String(firstCall?.prompt[0]?.content);
  assert.ok(system.startsWith("You are a test.\n\n# How to answer here"));
  assert.ok(system.includes("### search_journal\nSearch the journal."));
  const format = firstCall?.responseFormat;
  assert.equal(format?.type, "json");
  const schema = (format?.type === "json" ? format.schema : {}) as {
    properties: {
      toolCalls: { items: { properties: { name: { enum: string[] } } } };
    };
  };
  assert.deepEqual(schema.properties.toolCalls.items.properties.name.enum, [
    "search_journal",
  ]);
  assert.equal(
    userText(firstCall),
    "<transcript>\n<user>\nWhat did I plant?\n</user>\n</transcript>"
  );
  assert.equal(
    userText(secondCall),
    [
      "<transcript>",
      "<user>\nWhat did I plant?\n</user>",
      "",
      '<assistant>\nLet me check.\n<tool_call name="search_journal">{"query":"garden"}</tool_call>\n</assistant>',
      "",
      '<tool_result name="search_journal">\nYou planted tomatoes in May.\n</tool_result>',
      "</transcript>",
    ].join("\n")
  );

  assert.deepEqual(
    logLines(logFile).map((line) => [line.route, line.status]),
    [
      ["chat", "ok"],
      ["chat", "ok"],
    ]
  );
  const log = readFileSync(logFile, "utf8");
  for (const text of ["plant", "tomatoes", "garden"]) {
    assert.equal(log.includes(text), false, text);
  }
});

test("on the plan, an answer that is not JSON goes back as Chat's reply", async (t) => {
  const seen: PlanSeen = { calls: [], inputs: [] };
  const { standIn: started } = await planStandIn(t, ["Just text."], seen);
  const ollama = createOllama({ baseURL: started.url });
  const result = await generateText({
    instructions: "You are a test.",
    model: ollama(HAIKU),
    prompt: "Hi",
  });
  assert.equal(result.text, "Just text.");
});

test("on the plan, a call that meets the usage limit marks the run, and later calls fail at once", async (t) => {
  let calls = 0;
  const message = "Claude Code: You've hit your session limit · resets 9am";
  const {
    dir,
    logFile,
    standIn: started,
  } = await standIn(t, new MockLanguageModelV4(), {
    claudeSlots: 1,
    cloud: "claude",
    planModel: () =>
      new MockLanguageModelV4({
        doGenerate: () => {
          calls += 1;
          return Promise.reject(new ClaudePlanLimitError(message));
        },
      }),
  });
  const dream = await zigRequest(started.host, "/api/generate", {
    model: HAIKU,
    prompt: "Summarize.",
    stream: false,
  });
  assert.equal(dream.status, 500);
  assert.match(dream.body, limitPattern);
  assert.equal(planLimitReached(dir)?.message, message);
  assert.equal(started.limitedCalls(), 1);

  const chat = await zigRequest(started.host, "/api/chat", {
    messages: [{ content: "Hi", role: "user" }],
    model: HAIKU,
    stream: false,
  });
  assert.equal(chat.status, 500);
  assert.match(chat.body, limitPattern);
  assert.equal(calls, 1);
  assert.equal(started.limitedCalls(), 2);
  assert.deepEqual(
    logLines(logFile).map((line) => line.status),
    ["limit", "limit"]
  );
});

test("on the plan, the stand-in needs no AI Gateway model, and on AI Gateway it does", async (t) => {
  const dir = tempDir(t);
  const options = {
    backendHost: "127.0.0.1:1",
    capUsd: 1,
    logFile: join(dir, STANDIN_LOG_NAME),
    models: [HAIKU],
    prices: { [HAIKU]: { inputPerM: 0.1, outputPerM: 0.5 } },
    runDir: dir,
    sweepId: "test-sweep",
  };
  await assert.rejects(
    startCloudStandIn({ ...options, cloud: "gateway" }),
    gatewayModelPattern
  );
  const plan = await startCloudStandIn({ ...options, cloud: "claude" });
  await plan.stop();
});

test("stop closes the server and can be called twice", async (t) => {
  const { standIn: started } = await standIn(t, new MockLanguageModelV4());
  await started.stop();
  await started.stop();
  await assert.rejects(fetch(`${started.url}/version`));
});
