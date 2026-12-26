import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { mock } from "node:test";

import { MockLanguageModelV4 } from "ai/test";
import { z } from "zod";

import {
  CLAUDE_CONTEXT_NOTE,
  ClaudePlanLimitError,
  createClaudeCliModel,
} from "./claude-cli.ts";
import { NOT_GRADED_PLAN_LIMIT, planLimitReached } from "./claude-plan.ts";
import {
  loadJudgeCalls,
  loadPromptParts,
  promptHashOf,
  sideFilesOf,
} from "./details.ts";
import { gradesFileName } from "./dream-grade-cache.ts";
import { formatFactSheet, formatSourceForJudge } from "./dream-judge-input.ts";
import {
  createGrader,
  DEFAULT_MAX_OUTPUT_TOKENS,
  dreamSourceCall,
  dreamSourceMaterial,
  dreamSourceRubricHash,
  type Grader,
  type GraderOptions,
  graderFromEnv,
  ITEM_TITLES,
  JUDGE_TEMPERATURE,
  type JudgeCall,
  memoryRubricHash,
  NOT_GRADED_SPENDING_CAP,
  RUBRICS,
  type RubricKind,
  rubricHash,
  rubricMaterial,
  YES_NO_OUTPUT_TOKENS,
  type YesNoGrade,
  yesNoGradeSchema,
} from "./grader.ts";
import { journalContextLayout } from "./judge-context.ts";
import { LEDGER_FILE, reserve, totals } from "./ledger.ts";
import { MEMORY_RUBRICS } from "./memory-rubric.ts";
import type { ModelPrice } from "./prices.ts";
import {
  ENV_RESULTS,
  ENV_RUN_DIR,
  ENV_SWEEP_FILE,
  parseSweepFile,
} from "./schema.ts";

const referenceWhatASummarySaysPattern =
  /Reference \(what a good summary says\):\nThe author is engaged/u;
const acmeJudge1Pattern = /acme\/judge-1/u;
const sessionLimitPattern = /hit your session limit/u;
const hitYourLimitPattern = /hit your limit/u;

const outputToGradeJordanPattern = /Output to grade:\nJordan is your fiancé\./u;
const notGradedJudgeErrorPattern = /^not graded: judge error: .*boom/u;
const notGradedJudgeError2Pattern = /^not graded: judge error:/u;
const notGradedNoPricePattern = /not graded: no price for nobody\/unlisted/u;
const setupIdPattern = /^[0-9a-f]{10}$/u;
const notGradedNoRunPattern = /not graded: no run directory/u;
const boomPattern = /boom/u;

const couldNotReadTheSweepPattern = /could not read the sweep/u;
const MODEL_ID = "moonshotai/kimi-k3.1-pro";
const PRICE: ModelPrice = {
  cachedInputPerM: 0.2,
  inputPerM: 2,
  outputPerM: 10,
};
const EPSILON = 1e-9;

interface Usage {
  cached?: number;
  input: number;
  output: number;
}

function generateResult(
  text: string,
  usage: Usage = { input: 1000, output: 200 },
  providerMetadata?: Record<string, Record<string, string>>
) {
  return {
    content: [{ text, type: "text" as const }],
    finishReason: { raw: undefined, unified: "stop" as const },
    ...(providerMetadata === undefined ? {} : { providerMetadata }),
    usage: {
      inputTokens: {
        cacheRead: usage.cached,
        cacheWrite: undefined,
        noCache: usage.input - (usage.cached ?? 0),
        total: usage.input,
      },
      outputTokens: {
        reasoning: undefined,
        text: usage.output,
        total: usage.output,
      },
    },
    warnings: [],
  };
}

function verdict(overrides: Partial<YesNoGrade> = {}): string {
  return JSON.stringify({
    evidence: "You are engaged to Jordan.",
    pass: true,
    reason: "The output matches the reference.",
    ...overrides,
  });
}

function tempRunDir(): string {
  return join(mkdtempSync(join(tmpdir(), "sage-grader-")), "run");
}

function graderWith(
  model: MockLanguageModelV4,
  overrides: Partial<GraderOptions> = {}
): { grader: Grader; runDir: string } {
  const runDir = overrides.runDir ?? tempRunDir();
  const grader = createGrader({
    capUsd: 50,
    model,
    modelId: MODEL_ID,
    price: PRICE,
    runDir,
    sweepId: "sweep-1",
    ...overrides,
  });
  return { grader, runDir };
}

function mockReplying(text: string, usage?: Usage): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doGenerate: () => Promise.resolve(generateResult(text, usage)),
  });
}

function mockThrowing(error: Error): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doGenerate: () => Promise.reject(error),
  });
}

const factInput = {
  label: "summary-quality sam/summary/1",
  output: "Jordan is your fiancé.",
  reference: "The author is engaged to Jordan.",
};

function close(actual: number, expected: number): void {
  assert.ok(
    Math.abs(actual - expected) < EPSILON,
    `${actual} is not ${expected}`
  );
}

test.afterEach(() => {
  mock.restoreAll();
});

test("a yes-or-no grade returns the verdict, the reason, and the quote", async () => {
  const { grader } = graderWith(mockReplying(verdict()));
  const graded = await grader.summary(factInput);
  assert.equal(graded.pass, true);
  assert.equal(graded.notGraded, false);
  assert.equal(graded.reason, "The output matches the reference.");
  assert.equal(graded.evidence, "You are engaged to Jordan.");
  assert.equal(graded.model, MODEL_ID);
  assert.equal(graded.rubric, rubricHash());
  assert.ok(graded.callId !== undefined);
});

test("a failing verdict is a plain fail, not an error", async () => {
  const { grader } = graderWith(
    mockReplying(verdict({ pass: false, reason: "It names the wrong person." }))
  );
  const graded = await grader.summary(factInput);
  assert.equal(graded.pass, false);
  assert.equal(graded.notGraded, false);
  assert.equal(graded.reason, "It names the wrong person.");
});

test("a call reserves its estimate, then settles with the real cost", async () => {
  const model = mockReplying(verdict(), {
    cached: 400,
    input: 1000,
    output: 200,
  });
  const { grader, runDir } = graderWith(model);
  const graded = await grader.summary(factInput);
  // 600 fresh input at $2/M, 400 cached at $0.20/M, 200 output at $10/M.
  const expected = (600 * 2 + 400 * 0.2 + 200 * 10) / 1_000_000;
  close(graded.costUsd ?? -1, expected);
  const after = totals(runDir);
  assert.equal(after.calls, 1);
  assert.equal(after.reservedUsd, 0);
  close(after.spentUsd, expected);
  assert.equal(after.byModel[MODEL_ID].calls, 1);
});

function reservedLine(runDir: string): { estimateUsd: number; label: string } {
  const lines = readFileSync(join(runDir, LEDGER_FILE), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const reserved = lines.find((line) => line.type === "reserve");
  assert.ok(reserved);
  return reserved;
}

test("the estimate is prompt characters over four at the input price plus the expected answer, not the output cap", async () => {
  const { grader, runDir } = graderWith(mockReplying(verdict()));
  await grader.summary({ ...factInput, context: "x".repeat(4000) });
  const reserved = reservedLine(runDir);
  const promptChars =
    RUBRICS.summary.length +
    4000 +
    [
      "Reference (what a good summary says):\nThe author is engaged to Jordan.",
      "Output to grade:\nJordan is your fiancé.",
    ].join("\n\n").length;
  const expected =
    ((promptChars / 4) * 2 + YES_NO_OUTPUT_TOKENS * 10) / 1_000_000;
  close(reserved.estimateUsd, expected);
  assert.equal(reserved.label, factInput.label);
  assert.ok(
    YES_NO_OUTPUT_TOKENS < DEFAULT_MAX_OUTPUT_TOKENS,
    "the reservation is well under the cap"
  );
});

test("the request keeps the full output cap while the reservation counts the expected answer", async () => {
  const model = mockReplying(verdict());
  const { grader } = graderWith(model);
  await grader.summary(factInput);
  assert.equal(
    model.doGenerateCalls[0].maxOutputTokens,
    DEFAULT_MAX_OUTPUT_TOKENS
  );
});

test("a call that does not say how long its answer runs reserves the whole output cap", async () => {
  const { grader, runDir } = graderWith(
    mockReplying(JSON.stringify({ ok: true }))
  );
  await grader.judge({
    instructions: "x".repeat(400),
    item: "y".repeat(400),
    label: "unknown kind",
    schema: z.strictObject({ ok: z.boolean() }),
    schemaName: "unknown_grade",
  });
  close(
    reservedLine(runDir).estimateUsd,
    ((800 / 4) * 2 + DEFAULT_MAX_OUTPUT_TOKENS * 10) / 1_000_000
  );
});

test("an expected answer longer than the output cap reserves only the cap", async () => {
  const { grader, runDir } = graderWith(
    mockReplying(JSON.stringify({ ok: true })),
    { maxOutputTokens: 100 }
  );
  await grader.judge({
    expectedOutputTokens: 5000,
    instructions: "x".repeat(400),
    item: "y".repeat(400),
    label: "long answer",
    schema: z.strictObject({ ok: z.boolean() }),
    schemaName: "long_grade",
  });
  close(
    reservedLine(runDir).estimateUsd,
    ((800 / 4) * 2 + 100 * 10) / 1_000_000
  );
});

test("the request is cold, capped, tagged, and ordered for caching", async () => {
  const model = mockReplying(verdict());
  const { grader } = graderWith(model, { maxOutputTokens: 1234 });
  await grader.summary({
    ...factInput,
    context: "FACT SHEET AND JOURNAL",
    transcript: "TRANSCRIPT AND TOOL RESULTS",
  });
  assert.equal(model.doGenerateCalls.length, 1);
  const [call] = model.doGenerateCalls;
  assert.equal(call.temperature, 0);
  assert.equal(call.maxOutputTokens, 1234);
  assert.deepEqual(call.providerOptions?.gateway?.tags, [
    "sage-eval",
    "sweep-1",
  ]);

  const [system, user] = call.prompt;
  assert.equal(system.role, "system");
  assert.equal(system.content, RUBRICS.summary);
  assert.equal(user.role, "user");
  const parts = (user.content as { text: string; type: string }[]).map(
    (part) => part.text
  );
  assert.equal(parts.length, 3);
  assert.equal(parts[0], "FACT SHEET AND JOURNAL");
  assert.equal(parts[1], "TRANSCRIPT AND TOOL RESULTS");
  assert.match(parts[2], referenceWhatASummarySaysPattern);
  assert.match(parts[2], outputToGradeJordanPattern);
  assert.ok(
    parts[2].indexOf("Reference") < parts[2].indexOf("Output to grade"),
    "the reference comes before the output"
  );
});

test("a prompt with no context or transcript has only the item", async () => {
  const model = mockReplying(verdict());
  const { grader } = graderWith(model);
  await grader.summary(factInput);
  const [, user] = model.doGenerateCalls[0].prompt;
  assert.equal((user.content as unknown[]).length, 1);
});

test("a summary grade uses its own rubric, and the unused fact and extraction rubrics are gone", async () => {
  const model = mockReplying(verdict());
  const { grader } = graderWith(model);
  await grader.summary({
    label: "summary-quality",
    output: "A short summary.",
    reference: "The author started a new job.",
  });
  assert.equal(model.doGenerateCalls[0].prompt[0].content, RUBRICS.summary);
  assert.deepEqual(Object.keys(RUBRICS).sort(), [
    "aboutYou",
    "conversation",
    "dreamSource",
    "headToHead",
    "otherTopics",
    "reply",
    "summary",
    "topicPage",
  ]);
  assert.equal("factuality" in grader, false);
  assert.equal("extraction" in grader, false);
});

test("the spending cap stops the call before the model is asked", async () => {
  const model = mockReplying(verdict());
  const { grader, runDir } = graderWith(model, { capUsd: 0.0001 });
  const graded = await grader.summary(factInput);
  assert.equal(graded.notGraded, true);
  assert.equal(graded.pass, null);
  assert.equal(graded.reason, NOT_GRADED_SPENDING_CAP);
  assert.equal(graded.reason, "not graded: spending cap");
  assert.equal(model.doGenerateCalls.length, 0);
  assert.deepEqual(totals(runDir), {
    byModel: {},
    calls: 0,
    reservedUsd: 0,
    spentUsd: 0,
  });
});

test("money spent earlier counts against the cap", async () => {
  const runDir = tempRunDir();
  assert.ok(
    reserve(runDir, 1, { estimateUsd: 0.999, label: "earlier", model: "m" }).ok
  );
  const model = mockReplying(verdict());
  const { grader } = graderWith(model, { capUsd: 1, runDir });
  const graded = await grader.summary(factInput);
  assert.equal(graded.reason, NOT_GRADED_SPENDING_CAP);
  assert.equal(model.doGenerateCalls.length, 0);
});

test("a judge error is not graded, never a throw, and costs nothing", async () => {
  const { grader, runDir } = graderWith(mockThrowing(new Error("boom")));
  const graded = await grader.summary(factInput);
  assert.equal(graded.notGraded, true);
  assert.equal(graded.pass, null);
  assert.match(graded.reason, notGradedJudgeErrorPattern);
  const after = totals(runDir);
  assert.equal(after.spentUsd, 0);
  assert.equal(after.reservedUsd, 0);
});

test("a timeout keeps its estimate reserved, because the work may have been billed", async () => {
  const timeout = new Error("The operation timed out");
  timeout.name = "TimeoutError";
  const { grader, runDir } = graderWith(mockThrowing(timeout));
  const graded = await grader.summary(factInput);
  assert.equal(graded.notGraded, true);
  assert.ok(totals(runDir).reservedUsd > 0);
});

test("an answer that is not JSON is not graded, and its tokens are billed", async () => {
  const { grader, runDir } = graderWith(
    mockReplying("I think it is fine.", { input: 1000, output: 200 })
  );
  const graded = await grader.summary(factInput);
  assert.equal(graded.notGraded, true);
  assert.match(graded.reason, notGradedJudgeError2Pattern);
  close(totals(runDir).spentUsd, (1000 * 2 + 200 * 10) / 1_000_000);
});

test("an answer that does not match the schema is not graded", async () => {
  const { grader } = graderWith(
    mockReplying(JSON.stringify({ evidence: "x", pass: "yes", reason: "y" }))
  );
  const graded = await grader.summary(factInput);
  assert.equal(graded.notGraded, true);
  assert.equal(graded.pass, null);
});

test("an answer with a field missing is not graded", async () => {
  const { grader } = graderWith(
    mockReplying(JSON.stringify({ evidence: "x", reason: "y" }))
  );
  assert.equal((await grader.summary(factInput)).notGraded, true);
});

test("a long error message is shortened in the reason", async () => {
  const { grader } = graderWith(mockThrowing(new Error("x".repeat(2000))));
  const graded = await grader.summary(factInput);
  assert.ok(graded.reason.length < 400);
});

test("the cost the gateway reports wins over the computed cost", async () => {
  const model = new MockLanguageModelV4({
    doGenerate: () =>
      Promise.resolve(
        generateResult(
          verdict(),
          { input: 1000, output: 200 },
          {
            gateway: { cost: "0.0042" },
          }
        )
      ),
  });
  const { grader, runDir } = graderWith(model);
  const graded = await grader.summary(factInput);
  close(graded.costUsd ?? -1, 0.0042);
  close(totals(runDir).spentUsd, 0.0042);
});

test("a grader marked unavailable makes no call and says why", async () => {
  const model = mockReplying(verdict());
  const { grader, runDir } = graderWith(model, {
    unavailable: "not graded: no run directory",
  });
  const graded = await grader.summary(factInput);
  assert.equal(graded.reason, "not graded: no run directory");
  assert.equal(model.doGenerateCalls.length, 0);
  assert.equal(totals(runDir).calls, 0);
});

test("judge runs any schema, which is how later PRs add reply and Dream grades", async () => {
  const schema = z.strictObject({ ok: z.boolean() });
  const model = mockReplying(JSON.stringify({ ok: true }));
  const { grader } = graderWith(model);
  const outcome = await grader.judge({
    instructions: "Say ok.",
    item: "Anything.",
    label: "custom",
    schema,
    schemaName: "custom_grade",
  });
  assert.equal(outcome.ok, true);
  if (outcome.ok) {
    assert.deepEqual(outcome.value, { ok: true });
    assert.deepEqual(outcome.usage, { inputTokens: 1000, outputTokens: 200 });
  }
});

test("judge returns a failure for a prompt it cannot price instead of calling the model", async () => {
  const runDir = tempRunDir();
  const model = mockReplying(verdict());
  const grader = createGrader({
    capUsd: 50,
    model,
    modelId: "nobody/unlisted",
    runDir,
    sweepId: "sweep-1",
  });
  mock.method(globalThis, "fetch", () =>
    Promise.resolve(Response.json({ data: [], object: "list" }))
  );
  const graded = await grader.summary(factInput);
  assert.equal(graded.notGraded, true);
  assert.match(graded.reason, notGradedNoPricePattern);
  assert.equal(model.doGenerateCalls.length, 0);
});

// --- the Claude plan --------------------------------------------------------

/** A plan-run model that answers with Claude Code's API-price estimate attached. */
function planReplying(text: string, costUsd = 0.03): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doGenerate: () =>
      Promise.resolve({
        ...generateResult(text),
        providerMetadata: { claude: { costUsd } },
      }),
  });
}

function planGrader(
  model: MockLanguageModelV4,
  overrides: Partial<GraderOptions> = {}
): { grader: Grader; runDir: string } {
  return graderWith(model, {
    cloud: "claude",
    effort: "high",
    modelId: "claude-sonnet-5-5",
    price: undefined,
    ...overrides,
  });
}

test("a plan call reads no price, has no cap, and settles with Claude Code's estimate", async () => {
  const requested: string[] = [];
  mock.method(globalThis, "fetch", (input: string | URL | Request) => {
    requested.push(String(input));
    return Promise.reject(new Error("no network in this test"));
  });
  const model = planReplying(verdict(), 0.03);
  const { grader, runDir } = planGrader(model, { capUsd: 0 });
  const graded = await grader.summary(factInput);
  assert.equal(graded.notGraded, false);
  assert.equal(graded.pass, true);
  close(graded.costUsd ?? -1, 0.03);
  assert.deepEqual(requested, []);
  close(totals(runDir).spentUsd, 0.03);
  const [call] = model.doGenerateCalls;
  assert.equal(call?.temperature, undefined);
  assert.equal(call?.providerOptions, undefined);
});

test("a plan grade has its own rubric hash, and a gateway grade keeps its old one", () => {
  const { grader } = planGrader(planReplying(verdict()));
  assert.equal(grader.rubric, rubricHash({ cloud: "claude", effort: "high" }));
  assert.notEqual(grader.rubric, rubricHash());
  // The line that ends every plan call's system prompt is hashed too.
  assert.equal(
    rubricMaterial({ cloud: "claude" }).claude?.contextNote,
    CLAUDE_CONTEXT_NOTE
  );
  assert.notEqual(
    rubricHash({ cloud: "claude", effort: "high" }),
    rubricHash({ cloud: "claude", effort: "low" })
  );
  assert.equal(rubricHash({ cloud: "gateway" }), rubricHash());
  assert.notEqual(
    grader.dreamRubric,
    graderWith(mockReplying(verdict())).grader.dreamRubric
  );
});

test("the plan's usage limit marks the run, and later calls are not made", async () => {
  const limited = mockThrowing(
    new ClaudePlanLimitError("Claude Code: You've hit your session limit")
  );
  const { grader, runDir } = planGrader(limited);
  const first = await grader.summary(factInput);
  assert.equal(first.notGraded, true);
  assert.equal(first.reason, NOT_GRADED_PLAN_LIMIT);
  assert.match(planLimitReached(runDir)?.message ?? "", sessionLimitPattern);

  const fresh = planReplying(verdict());
  const { grader: next } = planGrader(fresh, { runDir });
  const second = await next.summary(factInput);
  assert.equal(second.reason, NOT_GRADED_PLAN_LIMIT);
  assert.equal(fresh.doGenerateCalls.length, 0);
});

test("a plan answer in the wrong format is billed at Claude Code's estimate, not $0", async () => {
  // What claude -p prints when it runs out of structured-output retries.
  const stdout = JSON.stringify({
    is_error: true,
    result: "I could not produce the format.",
    subtype: "error_max_structured_output_retries",
    total_cost_usd: 0.05,
    type: "result",
    usage: { input_tokens: 9000, output_tokens: 3000 },
  });
  const model = createClaudeCliModel({
    cwd: tmpdir(),
    env: { PATH: "/usr/bin" },
    model: "claude-sonnet-5-5",
    spawn: () => Promise.resolve({ code: 1, stderr: "", stdout }),
  });
  const runDir = tempRunDir();
  const grader = createGrader({
    capUsd: 50,
    cloud: "claude",
    effort: "high",
    model,
    modelId: "claude-sonnet-5-5",
    runDir,
    sweepId: "sweep-1",
  });
  const graded = await grader.summary(factInput);
  assert.equal(graded.notGraded, true);
  close(totals(runDir).spentUsd, 0.05);
});

test("a plan call's logged time leaves out its wait for a slot", async () => {
  const results = resultsFile();
  const runDir = tempRunDir();
  const slow = new MockLanguageModelV4({
    doGenerate: async () => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      return generateResult(verdict());
    },
  });
  const { grader } = planGrader(slow, {
    callLog: results,
    claudeSlots: 1,
    runDir,
  });
  await Promise.all([1, 2, 3].map(() => grader.summary(factInput)));
  const times = loadJudgeCalls(sideFilesOf(results).judgeCalls)
    .map((row) => {
      const start = Date.parse(row.startedAt);
      return { end: start + row.durationMs, start };
    })
    .sort((a, b) => a.start - b.start);
  assert.equal(times.length, 3);
  // With one slot, a call starts only when the one before it has ended. A time
  // that held the wait would overlap that call, however slow the machine is.
  for (const [index, time] of times.slice(1).entries()) {
    const before = times[index];
    assert.ok(
      before !== undefined && time.start >= before.end,
      `the logged times overlap: ${JSON.stringify(times)}`
    );
  }
});

test("a plan call waits for a free claude slot", async () => {
  const runDir = tempRunDir();
  let running = 0;
  let most = 0;
  const slow = new MockLanguageModelV4({
    doGenerate: async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 30));
      running -= 1;
      return generateResult(verdict());
    },
  });
  const { grader } = planGrader(slow, { claudeSlots: 2, runDir });
  const graded = await Promise.all(
    [1, 2, 3, 4, 5].map(() => grader.summary(factInput))
  );
  assert.ok(graded.every((item) => !item.notGraded));
  assert.equal(most, 2);
});

test("rubricHash is ten hex characters and follows the rubric text", () => {
  const before = rubricHash();
  assert.match(before, setupIdPattern);
  assert.equal(rubricHash(), before);
  const original = RUBRICS.summary;
  (RUBRICS as { summary: string }).summary = `${original} Be strict.`;
  try {
    assert.notEqual(rubricHash(), before);
  } finally {
    (RUBRICS as { summary: string }).summary = original;
  }
  assert.equal(rubricHash(), before);
});

/** Runs `change` with the exported prompt titles changed, then puts them back. */
function withTitle(
  kind: keyof typeof ITEM_TITLES,
  name: string,
  title: string,
  change: () => void
): void {
  const titles = ITEM_TITLES[kind] as Record<string, string>;
  const original = titles[name];
  titles[name] = title;
  try {
    change();
  } finally {
    titles[name] = original;
  }
}

test("rubricHash changes with the output cap and the temperature", () => {
  const before = rubricHash();
  assert.equal(
    rubricHash({ maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS }),
    before
  );
  assert.equal(rubricHash({ temperature: JUDGE_TEMPERATURE }), before);
  assert.notEqual(rubricHash({ maxOutputTokens: 4096 }), before);
  assert.notEqual(rubricHash({ temperature: 0.7 }), before);
});

test("a grader's rubric follows the output cap it was built with", () => {
  const { grader: standard } = graderWith(mockReplying(verdict()));
  const { grader: short } = graderWith(mockReplying(verdict()), {
    maxOutputTokens: 512,
  });
  assert.equal(standard.rubric, rubricHash());
  assert.equal(short.rubric, rubricHash({ maxOutputTokens: 512 }));
  assert.notEqual(short.rubric, standard.rubric);
});

test("a change that only touches the reply grade keeps the Dream hash, and so the cached Dream grades", () => {
  const titles = ITEM_TITLES.reply as { reply: string };
  const original = titles.reply;
  const beforeFile = gradesFileName(MODEL_ID, dreamSourceRubricHash());
  const beforeRubric = rubricHash();
  try {
    titles.reply = "Sage's reply to grade, reworded";
    assert.notEqual(rubricHash(), beforeRubric, "the whole hash still moves");
    assert.equal(
      gradesFileName(MODEL_ID, dreamSourceRubricHash()),
      beforeFile,
      "Dream accuracy reads its cached grades from a file named by the Dream hash"
    );
  } finally {
    titles.reply = original;
  }
});

test("the reply rubric and the other kinds' rubrics are not in the Dream hash", () => {
  const before = dreamSourceRubricHash();
  const rubrics = RUBRICS as Record<RubricKind, string>;
  for (const kind of ["reply", "summary"] as const) {
    const original = rubrics[kind];
    try {
      rubrics[kind] = `${original}\nA reworded line.`;
      assert.equal(dreamSourceRubricHash(), before, kind);
      assert.notEqual(rubricHash(), before, kind);
    } finally {
      rubrics[kind] = original;
    }
  }
});

test("the Dream hash changes with everything that shapes a Dream-source grade", () => {
  const before = dreamSourceRubricHash();
  assert.equal(
    dreamSourceRubricHash({ maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS }),
    before
  );
  assert.notEqual(dreamSourceRubricHash({ maxOutputTokens: 4096 }), before);
  assert.notEqual(dreamSourceRubricHash({ temperature: 0.7 }), before);
  const rubrics = RUBRICS as Record<RubricKind, string>;
  const original = rubrics.dreamSource;
  try {
    rubrics.dreamSource = `${original}\nA reworded line.`;
    assert.notEqual(dreamSourceRubricHash(), before, "the Dream rubric text");
  } finally {
    rubrics.dreamSource = original;
  }
  assert.deepEqual(Object.keys(dreamSourceMaterial()), [
    "kind",
    "layout",
    "maxOutputTokens",
    "temperature",
  ]);
  assert.equal(
    dreamSourceMaterial().layout,
    rubricMaterial().dreamSourceLayout
  );
});

test("a grader carries the Dream hash for its output cap", () => {
  const { grader: standard } = graderWith(mockReplying(verdict()));
  const { grader: short } = graderWith(mockReplying(verdict()), {
    maxOutputTokens: 512,
  });
  assert.equal(standard.dreamRubric, dreamSourceRubricHash());
  assert.equal(
    short.dreamRubric,
    dreamSourceRubricHash({ maxOutputTokens: 512 })
  );
  assert.notEqual(short.dreamRubric, standard.dreamRubric);
  assert.notEqual(standard.dreamRubric, standard.rubric);
});

test("rubricHash changes with the title of any block in the item section", () => {
  const before = rubricHash();
  for (const [kind, name] of [
    ["summary", "reference"],
    ["summary", "output"],
    ["reply", "checks"],
    ["reply", "details"],
    ["reply", "message"],
    ["reply", "reference"],
    ["reply", "reply"],
    ["reply", "toolCalls"],
    ["reply", "earlier"],
    ["reply", "memory"],
    ["conversation", "answer"],
    ["conversation", "conversation"],
    ["conversation", "details"],
    ["conversation", "memory"],
    ["headToHead", "conversationA"],
    ["headToHead", "conversationB"],
    ["headToHead", "details"],
    ["headToHead", "message"],
    ["headToHead", "replyA"],
    ["headToHead", "replyB"],
  ] as const) {
    withTitle(kind, name, "A different title", () => {
      assert.notEqual(rubricHash(), before, `${kind}.${name}`);
    });
    assert.equal(rubricHash(), before);
  }
});

test("the rubric hash material covers every part that shapes a grade", () => {
  const material = rubricMaterial();
  assert.deepEqual(Object.keys(material), [
    "answers",
    "conversation",
    "conversationRules",
    "dreamSourceLayout",
    "headToHead",
    "journalContext",
    "kinds",
    "maxOutputTokens",
    "memory",
    "reply",
    "rubrics",
    "temperature",
  ]);
  assert.deepEqual(material.rubrics, RUBRICS);
  assert.equal(material.journalContext, journalContextLayout());
  assert.equal(material.maxOutputTokens, DEFAULT_MAX_OUTPUT_TOKENS);
  assert.equal(material.temperature, JUDGE_TEMPERATURE);
  assert.deepEqual(Object.keys(material.answers), [
    "aboutYou",
    "conversation",
    "dreamSource",
    "headToHead",
    "otherTopics",
    "reply",
    "topicPage",
    "yesNo",
  ]);
  // The judge writes the fields in this order, so the order is part of the hash.
  assert.deepEqual(Object.keys(JSON.parse(material.answers.yesNo).properties), [
    "evidence",
    "reason",
    "pass",
  ]);
  assert.deepEqual(Object.keys(material.kinds), [
    "conversation",
    "dreamSource",
    "headToHead",
    "aboutYou",
    "otherTopics",
    "topicPage",
    "reply",
    "summary",
  ]);
  const memorySchemas: Record<string, string> = {
    aboutYou: "about_you_grade",
    otherTopics: "other_topics_grade",
    topicPage: "topic_page_grade",
  };
  for (const [kind, probe] of Object.entries(material.kinds)) {
    assert.equal(probe.instructions, RUBRICS[kind as RubricKind]);
    if (kind === "dreamSource") {
      continue;
    }
    const memorySchema = memorySchemas[kind];
    if (memorySchema !== undefined) {
      // A memory call is the fact sheet, then the item, with no transcript.
      assert.equal(probe.schemaName, memorySchema);
      assert.equal(probe.parts[0], "<fact sheet>");
      assert.equal(probe.parts[1], probe.item);
      assert.equal(probe.parts.length, 2);
      continue;
    }
    if (kind === "headToHead") {
      // The fact sheet, the person's message, then the labels and the two replies.
      assert.equal(probe.schemaName, "head_to_head");
      assert.equal(probe.parts[0], "<fact sheet and journal>");
      assert.equal(probe.parts[2], probe.item);
      assert.equal(probe.parts.length, 3);
      continue;
    }
    assert.equal(probe.schemaName, `${kind}_grade`);
    assert.equal(probe.parts[0], "<fact sheet and journal>");
    if (kind !== "reply" && kind !== "conversation") {
      // The user message goes out as the fact sheet, the transcript, then the item.
      assert.equal(probe.parts[1], "<transcript>");
    }
    assert.equal(probe.parts[2], probe.item);
    assert.equal(probe.parts.length, 3);
  }
  const { dreamSource, summary } = material.kinds;
  // A Dream grade has no transcript: the fact sheet, then the source and what Dream wrote.
  assert.equal(dreamSource.schemaName, "dream_source_grade");
  assert.deepEqual(dreamSource.parts, [
    "<fact sheet and journal>",
    dreamSource.item,
  ]);
  assert.equal(
    dreamSource.item,
    "Source (a journal entry):\n<source>\n\nWhat the app wrote from this source:\n[summary]\n<written>"
  );
  assert.equal(
    summary.item,
    [
      "Reference (what a good summary says):\n<reference>",
      "Output to grade:\n<output>",
    ].join("\n\n")
  );
});

test("the Dream-source rubric, schema, and prompt layout are inside the rubric hash", () => {
  const before = rubricHash();
  const original = RUBRICS.dreamSource;
  (RUBRICS as { dreamSource: string }).dreamSource = `${original} Be strict.`;
  try {
    assert.notEqual(rubricHash(), before);
  } finally {
    (RUBRICS as { dreamSource: string }).dreamSource = original;
  }
  assert.equal(rubricHash(), before);

  const material = rubricMaterial();
  assert.equal(material.rubrics.dreamSource, RUBRICS.dreamSource);
  // The judge writes the fields of a claim in this order, so the order is part of the hash.
  assert.deepEqual(
    Object.keys(
      JSON.parse(material.answers.dreamSource).properties.unsupportedClaims
        .items.properties
    ),
    ["itemKind", "itemText", "quote", "reason", "severity"]
  );
  // The layout covers both kinds of source, every kind of written item, and the fact sheet.
  const layout = material.dreamSourceLayout;
  for (const text of [
    "# Fact sheet for layout-probe",
    "Source (a journal entry):",
    "Source (a chat between User and Sage):",
    "What the app wrote from this source:",
    "[summary]",
    "[chat-summary]",
    "[chat-title]",
    "(nobody listed)",
    "(nothing listed)",
  ]) {
    assert.ok(layout.includes(text), text);
  }
  // Dream writes no facts, events, or profile any more.
  for (const gone of ["[profile]", "[fact]", "[event]"]) {
    assert.equal(layout.includes(gone), false, gone);
  }
});

test("the memory rubrics are in the rubric hash, and their own hash moves only with them", () => {
  const before = rubricHash();
  const memoryBefore = memoryRubricHash();
  const dreamBefore = dreamSourceRubricHash();
  for (const kind of ["aboutYou", "topicPage", "otherTopics"] as const) {
    const original = RUBRICS[kind];
    (RUBRICS as Record<string, string>)[kind] = `${original} Be strict.`;
    try {
      assert.notEqual(rubricHash(), before, kind);
    } finally {
      (RUBRICS as Record<string, string>)[kind] = original;
    }
  }
  // The memory calls read their text from MEMORY_RUBRICS, which RUBRICS shares.
  const original = MEMORY_RUBRICS.aboutYou;
  (MEMORY_RUBRICS as Record<string, string>).aboutYou =
    `${original} Be strict.`;
  try {
    assert.notEqual(memoryRubricHash(), memoryBefore);
    assert.equal(dreamSourceRubricHash(), dreamBefore);
  } finally {
    (MEMORY_RUBRICS as Record<string, string>).aboutYou = original;
  }
  // A reply rubric change keeps the memory grades.
  const { reply } = RUBRICS;
  (RUBRICS as { reply: string }).reply = `${reply} Be strict.`;
  try {
    assert.equal(memoryRubricHash(), memoryBefore);
  } finally {
    (RUBRICS as { reply: string }).reply = reply;
  }
  assert.equal(memoryRubricHash(), memoryBefore);
  assert.notEqual(memoryRubricHash({ temperature: 0.7 }), memoryBefore);
  assert.notEqual(memoryBefore, dreamBefore);
});

test("a grader names its memory grade cache by the memory rubric hash", () => {
  const { grader } = graderWith(mockReplying(verdict()));
  assert.equal(grader.memoryRubric, memoryRubricHash());
  assert.notEqual(grader.memoryRubric, grader.rubric);
});

test("the Dream-source call is built from the same layout the rubric hash reads", () => {
  const source = {
    sourceId: "2026-09-03-lost-mia",
    sourceKind: "entry",
    sourceText: '2026-09-03, "Lost Mia"\n\nLost Mia today.',
    written: [{ itemKind: "summary", text: "Mia died today." }],
  } as const;
  const context = formatFactSheet({
    id: "sam",
    personCase: { about: "A test author.", cast: [], timeline: [] },
  });
  const call = dreamSourceCall({
    context,
    label: "dream-accuracy sam/dream/x",
    source: { ...source, written: [...source.written] },
  });
  assert.equal(call.instructions, RUBRICS.dreamSource);
  assert.equal(call.context, context);
  assert.equal(
    call.item,
    formatSourceForJudge({ ...source, written: [...source.written] })
  );
  assert.equal(call.schemaName, rubricMaterial().kinds.dreamSource.schemaName);
  assert.equal(call.transcript, undefined);
});

test("the prompts a grader sends are the ones the rubric hash was made from", async () => {
  const model = mockReplying(verdict());
  const { grader } = graderWith(model);
  await grader.summary({
    context: "<fact sheet and journal>",
    label: "probe",
    output: "<output>",
    reference: "<reference>",
    transcript: "<transcript>",
  });
  const [call] = model.doGenerateCalls;
  const sent = JSON.stringify(call.prompt);
  const { summary } = rubricMaterial().kinds;
  for (const part of summary.parts) {
    assert.ok(sent.includes(JSON.stringify(part).slice(1, -1)), part);
  }
  assert.ok(sent.indexOf("<fact sheet") < sent.indexOf("<transcript>"));
  assert.ok(sent.indexOf("<transcript>") < sent.indexOf("Reference (what"));
  assert.equal(call.temperature, JUDGE_TEMPERATURE);
  assert.equal(call.maxOutputTokens, DEFAULT_MAX_OUTPUT_TOKENS);
});

test("the yes-or-no schema asks for the quote first, then the reason, then the verdict", () => {
  assert.deepEqual(Object.keys(yesNoGradeSchema.shape), [
    "evidence",
    "reason",
    "pass",
  ]);
});

// ---------------------------------------------------------------------------
// graderFromEnv
// ---------------------------------------------------------------------------

function sweepFile(sweep: Record<string, unknown>): string {
  const path = join(
    mkdtempSync(join(tmpdir(), "sage-grader-sweep-")),
    "s.json"
  );
  writeFileSync(path, JSON.stringify(parseSweepFile(sweep)));
  return path;
}

test("graderFromEnv without a run directory grades nothing and says so", async () => {
  const grader = graderFromEnv({ [ENV_SWEEP_FILE]: sweepFile({}) });
  const graded = await grader.summary(factInput);
  assert.equal(graded.notGraded, true);
  assert.match(graded.reason, notGradedNoRunPattern);
  assert.match(graded.reason, new RegExp(ENV_RUN_DIR, "u"));
});

test("graderFromEnv reports an unreadable sweep as not graded instead of throwing", async () => {
  const grader = graderFromEnv({
    [ENV_RUN_DIR]: tempRunDir(),
    [ENV_SWEEP_FILE]: join(tmpdir(), "sage-grader-missing", "sweep.json"),
  });
  const graded = await grader.summary(factInput);
  assert.equal(graded.notGraded, true);
  assert.match(graded.reason, couldNotReadTheSweepPattern);
});

test("graderFromEnv does not need a setup id to read the judge settings", () => {
  const grader = graderFromEnv({
    [ENV_RUN_DIR]: tempRunDir(),
    [ENV_SWEEP_FILE]: sweepFile({
      chatModels: ["a", "b"],
      judge: { claude: { model: "claude-acme-2" } },
    }),
  });
  assert.equal(grader.modelId, "claude-acme-2");
});

test("graderFromEnv uses the Claude plan unless the sweep says gateway", () => {
  const onPlan = graderFromEnv({
    [ENV_RUN_DIR]: tempRunDir(),
    [ENV_SWEEP_FILE]: sweepFile({}),
  });
  assert.equal(onPlan.modelId, "claude-sonnet-5-5");
  assert.equal(onPlan.rubric, rubricHash({ cloud: "claude", effort: "high" }));
  const onGateway = graderFromEnv({
    [ENV_RUN_DIR]: tempRunDir(),
    [ENV_SWEEP_FILE]: sweepFile({ cloud: "gateway" }),
  });
  assert.equal(onGateway.modelId, "deepseek/deepseek-v4.1-flash");
  assert.equal(onGateway.rubric, rubricHash());
});

test("graderFromEnv takes the judge model and the cap from the sweep file", async () => {
  const requested: string[] = [];
  mock.method(globalThis, "fetch", (input: string | URL | Request) => {
    requested.push(String(input));
    return Promise.resolve(
      Response.json({
        data: [
          {
            id: "acme/judge-1",
            pricing: { input: "0.000001", output: "0.000002" },
          },
        ],
        object: "list",
      })
    );
  });
  const runDir = tempRunDir();
  const grader = graderFromEnv({
    [ENV_RUN_DIR]: runDir,
    [ENV_SWEEP_FILE]: sweepFile({
      cloud: "gateway",
      judge: { model: "acme/judge-1" },
      spendingCapUsd: 0,
    }),
  });
  assert.equal(grader.modelId, "acme/judge-1");
  const graded = await grader.summary(factInput);
  assert.equal(graded.reason, NOT_GRADED_SPENDING_CAP);
  assert.deepEqual(requested, ["https://ai-gateway.vercel.sh/v1/models"]);
  // The price is saved in the run directory for the other eval processes.
  assert.match(
    readFileSync(join(runDir, "prices.json"), "utf8"),
    acmeJudge1Pattern
  );
});

// ---------------------------------------------------------------------------
// The judge-calls file
// ---------------------------------------------------------------------------

const FACT_INPUT = {
  context: "The author is engaged.",
  label: "summary-quality sam/summary/2",
  output: "Jordan is your fiancé.",
  ref: { itemId: "sam/fact/2", repeat: 1 },
  reference: "The author is engaged to Jordan.",
};

/** A results file in a folder of its own, the way a pass has one. */
function resultsFile(): string {
  return join(
    mkdtempSync(join(tmpdir(), "sage-grader-log-")),
    "grade.results.jsonl"
  );
}

/** A reply with its reasoning first, as a reasoning model writes one. */
function replyingWithReasoning(
  text: string,
  reasoning: string
): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doGenerate: () =>
      Promise.resolve({
        ...generateResult(text),
        content: [
          { text: reasoning, type: "reasoning" as const },
          { text, type: "text" as const },
        ],
      }),
  });
}

test("a judged call is logged with its thinking, its ref, its usage, and its prompt", async () => {
  const results = resultsFile();
  const { grader } = graderWith(
    replyingWithReasoning(verdict(), "Jordan is the fiancé, so it passes."),
    { callLog: results }
  );
  const graded = await grader.summary(FACT_INPUT);
  assert.equal(graded.notGraded, false);

  const rows = loadJudgeCalls(sideFilesOf(results).judgeCalls);
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.equal(row.callId, graded.callId);
  assert.equal(row.thinking, "Jordan is the fiancé, so it passes.");
  assert.deepEqual(row.ref, { itemId: "sam/fact/2", repeat: 1 });
  assert.equal(row.label, FACT_INPUT.label);
  assert.equal(row.schemaName, "summary_grade");
  assert.equal(row.model, MODEL_ID);
  assert.deepEqual(row.usage, { inputTokens: 1000, outputTokens: 200 });
  assert.equal(row.rawText, undefined);
  assert.equal(row.error, undefined);

  // The rubric and the parts are in the prompt-parts file, under the hashes the row names.
  const texts = new Map(
    loadPromptParts(sideFilesOf(results).promptParts).map((part) => [
      part.hash,
      part.text,
    ])
  );
  assert.equal(row.system, promptHashOf(RUBRICS.summary));
  assert.equal(texts.get(row.system), RUBRICS.summary);
  assert.equal(row.parts.length, 2);
  assert.equal(texts.get(row.parts[0]), "The author is engaged.");
});

test("a plan call is logged with Claude Code's API-price estimate, and the usage limit with its reason", async () => {
  const results = resultsFile();
  const { grader, runDir } = planGrader(planReplying(verdict(), 0.02), {
    callLog: results,
  });
  const graded = await grader.summary(FACT_INPUT);
  assert.equal(graded.notGraded, false);
  const [row] = loadJudgeCalls(sideFilesOf(results).judgeCalls);
  assert.equal(row.callId, graded.callId);
  assert.equal(row.model, "claude-sonnet-5-5");
  close(row.costUsd ?? -1, 0.02);

  const limited = planGrader(
    mockThrowing(
      new ClaudePlanLimitError("Claude Code: You've hit your limit")
    ),
    { callLog: results, runDir }
  ).grader;
  assert.equal(
    (await limited.summary(FACT_INPUT)).reason,
    NOT_GRADED_PLAN_LIMIT
  );
  const rows = loadJudgeCalls(sideFilesOf(results).judgeCalls);
  assert.equal(rows.length, 2);
  assert.match(rows[1]?.error ?? "", hitYourLimitPattern);
});

test("a wrong-format answer is logged with its raw text and its error", async () => {
  const results = resultsFile();
  const { grader } = graderWith(mockReplying("Yes, the author is engaged."), {
    callLog: results,
  });
  const graded = await grader.summary(FACT_INPUT);
  assert.equal(graded.notGraded, true);

  const [row] = loadJudgeCalls(sideFilesOf(results).judgeCalls);
  assert.equal(row.rawText, "Yes, the author is engaged.");
  assert.ok((row.error ?? "").length > 0);
  assert.equal(row.thinking, undefined);
});

test("a call that fails outright is logged with its error and no cost", async () => {
  const results = resultsFile();
  const { grader } = graderWith(mockThrowing(new Error("boom")), {
    callLog: results,
  });
  const graded = await grader.summary(FACT_INPUT);
  assert.equal(graded.notGraded, true);

  const [row] = loadJudgeCalls(sideFilesOf(results).judgeCalls);
  assert.match(row.error ?? "", boomPattern);
  assert.equal(row.costUsd, 0);
  assert.equal(row.rawText, undefined);
});

test("two calls about the same person write the fact sheet once", async () => {
  const results = resultsFile();
  const { grader } = graderWith(mockReplying(verdict()), { callLog: results });
  await grader.summary(FACT_INPUT);
  await grader.summary({
    ...FACT_INPUT,
    label: "summary-quality sam/summary/3",
    ref: { itemId: "sam/fact/3", repeat: 1 },
  });

  assert.equal(loadJudgeCalls(sideFilesOf(results).judgeCalls).length, 2);
  const sheet = promptHashOf("The author is engaged.");
  const written = loadPromptParts(sideFilesOf(results).promptParts).filter(
    (part) => part.hash === sheet
  );
  assert.equal(written.length, 1);
});

test("a grader with no results file logs nothing", async () => {
  const elsewhere = resultsFile();
  const { grader } = graderWith(mockReplying(verdict()));
  const graded = await grader.summary(FACT_INPUT);
  assert.equal(graded.notGraded, false);
  assert.equal(existsSync(sideFilesOf(elsewhere).judgeCalls), false);
  assert.equal(existsSync(sideFilesOf(elsewhere).promptParts), false);
});

test("a Dream grade served from the cache is logged as a call that spent nothing", () => {
  const results = resultsFile();
  const { grader } = graderWith(mockReplying(verdict()), { callLog: results });
  const call: JudgeCall<typeof yesNoGradeSchema> = {
    instructions: RUBRICS.dreamSource,
    item: "Source: the entry says so.",
    label: "dream-accuracy sam/dream/x",
    ref: { itemId: "sam/dream/x", repeat: 1 },
    schema: yesNoGradeSchema,
    schemaName: "dream_source_grade",
  };
  const callId = grader.recordCached?.(call, "The source says so.");
  assert.ok(callId);

  const [row] = loadJudgeCalls(sideFilesOf(results).judgeCalls);
  assert.equal(row.callId, callId);
  assert.equal(row.cached, true);
  assert.equal(row.costUsd, 0);
  assert.equal(row.thinking, "The source says so.");
  assert.deepEqual(row.ref, { itemId: "sam/dream/x", repeat: 1 });
});

test("a cached Dream grade with no results file returns no call id and writes nothing", () => {
  const elsewhere = resultsFile();
  const { grader } = graderWith(mockReplying(verdict()));
  const call: JudgeCall<typeof yesNoGradeSchema> = {
    instructions: RUBRICS.dreamSource,
    item: "Source.",
    label: "dream-accuracy sam/dream/x",
    schema: yesNoGradeSchema,
    schemaName: "dream_source_grade",
  };
  assert.equal(grader.recordCached?.(call), undefined);
  assert.equal(existsSync(sideFilesOf(elsewhere).judgeCalls), false);
});

test("graderFromEnv logs beside the pass's results file, and logs nothing without one", () => {
  const results = resultsFile();
  const call: JudgeCall<typeof yesNoGradeSchema> = {
    instructions: RUBRICS.dreamSource,
    item: "Source.",
    label: "dream-accuracy sam/dream/x",
    schema: yesNoGradeSchema,
    schemaName: "dream_source_grade",
  };
  const env = {
    [ENV_RUN_DIR]: tempRunDir(),
    [ENV_SWEEP_FILE]: sweepFile({ judge: { model: "acme/judge-1" } }),
  };
  const bare = graderFromEnv(env);
  assert.equal(bare.recordCached?.(call), undefined);

  const logged = graderFromEnv({ ...env, [ENV_RESULTS]: results });
  const callId = logged.recordCached?.(call);
  assert.ok(callId);
  assert.deepEqual(
    loadJudgeCalls(sideFilesOf(results).judgeCalls).map((row) => row.callId),
    [callId]
  );
});
