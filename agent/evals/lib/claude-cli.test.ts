import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { generateText, NoObjectGeneratedError, Output } from "ai";
import { z } from "zod";

import {
  CLAUDE_CONTEXT_NOTE,
  ClaudePlanLimitError,
  type ClaudeResult,
  ClaudeSignInError,
  type ClaudeSpawnInput,
  claudeArgs,
  claudeChildEnv,
  createClaudeCliModel,
  planLimitIn,
  spawnClaude,
} from "./claude-cli.ts";
import { processIsGone } from "./ledger.ts";

const answerSchema = z.object({ reason: z.string(), score: z.number() });
const planLimitPattern = /hit your session limit/u;
const signInPattern = /claude auth login/u;
const notOnPathPattern = /not on PATH/u;
const needsSystemPattern = /needs a system prompt/u;
const oneUserMessagePattern = /one user message, not assistant messages/u;

/** Waits for a file a child process writes once it has started. */
function waitForFile(path: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const poll = setInterval(() => {
      if (existsSync(path)) {
        clearInterval(poll);
        resolve();
      } else if (Date.now() > deadline) {
        clearInterval(poll);
        reject(new Error(`${path} did not appear within ${timeoutMs} ms`));
      }
    }, 10);
  });
}

/** Claude Code's result line, as `claude -p --output-format json` prints it. */
function result(overrides: Partial<ClaudeResult> = {}): string {
  return JSON.stringify({
    is_error: false,
    result: "",
    structured_output: { reason: "Kind.", score: 4 },
    subtype: "success",
    total_cost_usd: 0.012,
    type: "result",
    usage: {
      cache_creation_input_tokens: 100,
      cache_read_input_tokens: 900,
      input_tokens: 50,
      output_tokens: 40,
      output_tokens_details: { thinking_tokens: 25 },
    },
    ...overrides,
  });
}

/** A `claude` that prints the given results in turn and remembers each call. */
function fakeClaude(outputs: string[], code = 0) {
  const calls: ClaudeSpawnInput[] = [];
  const spawn = (input: ClaudeSpawnInput) => {
    calls.push(input);
    const stdout = outputs[Math.min(calls.length - 1, outputs.length - 1)];
    return Promise.resolve({ code, stderr: "", stdout: stdout ?? "" });
  };
  return { calls, spawn };
}

function ask(spawn: ReturnType<typeof fakeClaude>["spawn"], maxRetries = 0) {
  return generateText({
    maxOutputTokens: 2048,
    maxRetries,
    messages: [
      {
        content: [
          { text: "The person.", type: "text" },
          { text: "The reply to grade.", type: "text" },
        ],
        role: "user",
      },
    ],
    model: createClaudeCliModel({
      cwd: tmpdir(),
      effort: "high",
      env: {
        AI_GATEWAY_API_KEY: "gw",
        ANTHROPIC_API_KEY: "sk",
        HOME: "/Users/someone",
        PATH: "/usr/bin",
      },
      model: "claude-sonnet-5-5",
      spawn,
    }),
    output: Output.object({ name: "answer", schema: answerSchema }),
    system: "Grade the reply.",
  });
}

test("each call runs claude -p with no tools, no customizations, and no saved session", () => {
  const args = claudeArgs({
    effort: "medium",
    model: "claude-sonnet-5-5",
    schema: { type: "object" },
    system: "Grade it.",
  });
  const after = (flag: string) => args[args.indexOf(flag) + 1];
  assert.equal(args[0], "-p");
  assert.equal(after("--output-format"), "json");
  assert.equal(after("--model"), "claude-sonnet-5-5");
  assert.equal(after("--effort"), "medium");
  assert.equal(after("--system-prompt"), `Grade it.\n\n${CLAUDE_CONTEXT_NOTE}`);
  assert.equal(after("--json-schema"), '{"type":"object"}');
  assert.equal(after("--tools"), "");
  for (const flag of [
    "--safe-mode",
    "--strict-mcp-config",
    "--no-session-persistence",
    "--disable-slash-commands",
  ]) {
    assert.ok(args.includes(flag), flag);
  }
  assert.ok(!args.includes("--bare"), "bare mode refuses the plan sign-in");
});

test("a claude process gets no key, token, or Claude Code setting", () => {
  const env = claudeChildEnv(
    {
      AI_GATEWAY_API_KEY: "gw",
      ANTHROPIC_API_KEY: "sk",
      ANTHROPIC_BASE_URL: "http://127.0.0.1:1",
      CLAUDE_CODE_OAUTH_TOKEN: "oat",
      CLAUDE_CODE_SIMPLE: "1",
      CLAUDE_CODE_USE_BEDROCK: "1",
      CLAUDECODE: "1",
      HOME: "/Users/someone",
      HTTPS_PROXY: "http://proxy:8080",
      LC_ALL: "en_US.UTF-8",
      NODE_EXTRA_CA_CERTS: "/etc/extra.pem",
      PATH: "/usr/bin",
      SAGE_EVAL_RUN_DIR: "/tmp/run",
      VERCEL_OIDC_TOKEN: "oidc",
    },
    4096
  );
  assert.deepEqual(env, {
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: "4096",
    HOME: "/Users/someone",
    HTTPS_PROXY: "http://proxy:8080",
    LC_ALL: "en_US.UTF-8",
    NODE_EXTRA_CA_CERTS: "/etc/extra.pem",
    PATH: "/usr/bin",
  });
});

test("an answer comes back as the object, with its tokens and Claude Code's cost estimate", async () => {
  const claude = fakeClaude([result()]);
  const answer = await ask(claude.spawn);
  assert.deepEqual(answer.output, { reason: "Kind.", score: 4 });
  assert.equal(answer.usage.inputTokens, 1050);
  assert.equal(answer.usage.inputTokenDetails.cacheReadTokens, 900);
  assert.equal(answer.usage.outputTokens, 40);
  assert.deepEqual(answer.providerMetadata, { claude: { costUsd: 0.012 } });
  const [call] = claude.calls;
  assert.equal(call?.input, "The person.\n\nThe reply to grade.");
  assert.equal(
    call?.args[(call?.args.indexOf("--system-prompt") ?? 0) + 1],
    `Grade the reply.\n\n${CLAUDE_CONTEXT_NOTE}`
  );
  assert.equal(call?.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS, "2048");
  assert.equal(call?.env.ANTHROPIC_API_KEY, undefined);
  assert.equal(call?.env.AI_GATEWAY_API_KEY, undefined);
});

test("no valid answer after Claude Code's own retries is no object, not a crash", async () => {
  const claude = fakeClaude([
    result({
      errors: ["The answer did not match the schema."],
      is_error: true,
      result: undefined,
      structured_output: undefined,
      subtype: "error_max_structured_output_retries",
    }),
  ]);
  // The SDK checks the answer when the grader reads `output`.
  await assert.rejects(
    ask(claude.spawn).then((answer) => answer.output),
    (error) => NoObjectGeneratedError.isInstance(error)
  );
});

test("the plan's usage limit is its own error, and is not retried", async () => {
  const claude = fakeClaude([
    result({
      is_error: true,
      result: "You've hit your session limit · resets 3pm",
      structured_output: undefined,
    }),
  ]);
  const error = await ask(claude.spawn, 2).then(
    () => assert.fail("expected the limit"),
    (caught: unknown) => caught
  );
  assert.ok(error instanceof ClaudePlanLimitError);
  assert.match(planLimitIn(error)?.message ?? "", planLimitPattern);
  assert.equal(claude.calls.length, 1);
});

/** What a call that fails with this text comes to, and how many times it ran `claude`. */
async function failureOf(text: string, status: number | null = null) {
  const claude = fakeClaude([
    result({
      api_error_status: status,
      is_error: true,
      result: text,
      structured_output: undefined,
    }),
  ]);
  const error = await ask(claude.spawn, 2).then(
    () => assert.fail("expected a failure"),
    (caught: unknown) => caught
  );
  return { calls: claude.calls.length, error };
}

test("every way Claude Code says the plan is used up is the plan limit, not retried", async () => {
  for (const text of [
    "You've hit your session limit · resets 3pm",
    "You've hit your weekly limit · resets Mon",
    "You've reached your Fable limit.",
    "Fable limit reached · continuing on Sonnet uses usage credits",
    "You've hit your monthly spend limit.",
    "You've hit your team's shared budget. /model to switch models.",
    "You're out of usage credits. Switch to another model to continue.",
    "Usage limit reached",
    "Sonnet 5.5 requires usage credits.",
    "You've hit your fast limit",
  ]) {
    // biome-ignore lint/performance/noAwaitInLoops: one message at a time keeps the call counts apart.
    const { calls, error } = await failureOf(text, 429);
    assert.ok(planLimitIn(error) instanceof ClaudePlanLimitError, text);
    assert.equal(calls, 1, text);
  }
});

test("a status code in the text is not a busy service", async () => {
  for (const [text, status] of [
    ["API Error: response exceeded the 15290 output token maximum", null],
    ["request req_011CV5290abc failed: invalid schema", 400],
  ] as const) {
    // biome-ignore lint/performance/noAwaitInLoops: one message at a time keeps the call counts apart.
    const { calls, error } = await failureOf(text, status);
    assert.equal(planLimitIn(error), undefined, text);
    assert.equal(calls, 1, text);
  }
  assert.equal(
    (await failureOf("API Error: 503 Service Unavailable")).calls,
    3
  );
});

test("a busy service is retried, and the limit is still found after retries", async () => {
  const busy = result({
    api_error_status: 529,
    is_error: true,
    result: "API Error: Overloaded",
    structured_output: undefined,
  });
  const claude = fakeClaude([
    busy,
    busy,
    result({
      is_error: true,
      result: "You've hit your session limit",
      structured_output: undefined,
    }),
  ]);
  const error = await ask(claude.spawn, 2).then(
    () => assert.fail("expected a failure"),
    (caught: unknown) => caught
  );
  assert.equal(claude.calls.length, 3);
  assert.ok(planLimitIn(error) instanceof ClaudePlanLimitError);

  const recovers = fakeClaude([busy, result()]);
  const answer = await ask(recovers.spawn, 2);
  assert.deepEqual(answer.output, { reason: "Kind.", score: 4 });
});

test("a failed sign-in says how to sign in, and is not retried", async () => {
  const claude = fakeClaude(
    [
      result({
        is_error: true,
        result:
          "Failed to authenticate: OAuth session expired and could not be refreshed",
        structured_output: undefined,
        subtype: "success",
      }),
    ],
    1
  );
  const error = await ask(claude.spawn, 2).then(
    () => assert.fail("expected a sign-in error"),
    (caught: unknown) => caught
  );
  assert.ok(error instanceof ClaudeSignInError);
  assert.match((error as Error).message, signInPattern);
  assert.equal(claude.calls.length, 1);
});

test("a run that prints no result counts as busy, and is retried", async () => {
  const claude = fakeClaude(["", result()]);
  const answer = await ask(claude.spawn, 1);
  assert.deepEqual(answer.output, { reason: "Kind.", score: 4 });
  assert.equal(claude.calls.length, 2);
});

test("the claude backend refuses anything but one system prompt and user text", async () => {
  const model = createClaudeCliModel({
    model: "claude-sonnet-5-5",
    spawn: fakeClaude([result()]).spawn,
  });
  await assert.rejects(async () => {
    await model.doGenerate({
      prompt: [{ content: [{ text: "hi", type: "text" }], role: "user" }],
    });
  }, needsSystemPattern);
  await assert.rejects(async () => {
    await model.doGenerate({
      prompt: [
        { content: "Grade it.", role: "system" },
        { content: [{ text: "hi", type: "text" }], role: "assistant" },
      ],
    });
  }, oneUserMessagePattern);
});

test("an abort stops the one process the call started", async () => {
  const controller = new AbortController();
  const started = Date.now();
  const run = spawnClaude({
    args: ["-e", "setTimeout(() => {}, 10000)"],
    command: process.execPath,
    cwd: tmpdir(),
    env: { PATH: process.env.PATH ?? "" },
    input: "",
    signal: controller.signal,
  });
  setTimeout(() => controller.abort(), 50);
  await assert.rejects(run, (error) => (error as Error).name === "AbortError");
  assert.ok(Date.now() - started < 5000);
});

test("an aborted process that ignores SIGTERM is killed before the call gives up", async () => {
  const pidFile = join(
    mkdtempSync(join(tmpdir(), "sage-claude-abort-")),
    "pid"
  );
  const controller = new AbortController();
  const run = spawnClaude({
    args: [
      "-e",
      // It ignores SIGTERM before it writes its pid, and the rename makes the
      // whole file appear at once.
      `const fs = require("node:fs"); process.on("SIGTERM", () => {}); fs.writeFileSync(${JSON.stringify(`${pidFile}.tmp`)}, String(process.pid)); fs.renameSync(${JSON.stringify(`${pidFile}.tmp`)}, ${JSON.stringify(pidFile)}); setTimeout(() => {}, 10000);`,
    ],
    command: process.execPath,
    cwd: tmpdir(),
    env: { PATH: process.env.PATH ?? "" },
    input: "",
    killGraceMs: 200,
    signal: controller.signal,
  });
  // A fixed delay could end the process before it started on a busy machine,
  // so the abort waits until it has written its pid.
  await waitForFile(pidFile);
  controller.abort();
  await assert.rejects(run, (error) => (error as Error).name === "AbortError");
  // The call gave up only once the process it started had exited.
  assert.ok(processIsGone(Number(readFileSync(pidFile, "utf8"))));
});

test("a missing claude CLI says so", async () => {
  await assert.rejects(
    spawnClaude({
      args: [],
      command: "sage-eval-no-such-command",
      cwd: tmpdir(),
      env: { PATH: "/nonexistent" },
      input: "",
    }),
    notOnPathPattern
  );
});
