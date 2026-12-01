import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { EveEvalResult } from "eve/evals";
import type { EveEvalCompleteContext } from "eve/evals/reporters";

import {
  assertionLabel,
  loadRecordedResults,
  sageEvalRecorder,
} from "./recorder.ts";

const notValidJSONPattern = /not valid JSON/u;

test("loadRecordedResults returns an empty list when the file is missing", () => {
  assert.deepEqual(
    loadRecordedResults(join(tmpdir(), "sage-eval-results-missing.jsonl")),
    []
  );
});

test("sageEvalRecorder writes rows that loadRecordedResults reads back", () => {
  const path = join(
    mkdtempSync(join(tmpdir(), "sage-eval-results-")),
    "eval-results.jsonl"
  );
  const reporter = sageEvalRecorder(path);
  reporter.onEvalComplete(
    sampleResult({
      id: "chat/0000",
      verdict: "passed",
    }),
    sampleContext({
      caseId: "sam-example",
      index: 0,
      question: "Who is Sam?",
      reference: "Sam is the user's partner.",
    })
  );
  reporter.onEvalComplete(
    sampleResult({
      assertions: [
        {
          errored: false,
          metadata: { output: "Sam is your partner." },
          name: "chat factuality",
          passed: true,
          score: 1,
          severity: "soft",
        },
      ],
      completedAt: "2026-09-16T22:00:03.000Z",
      id: "chat-judge/0000",
      startedAt: "2026-09-16T22:00:02.000Z",
      verdict: "passed",
    })
  );
  const rows = loadRecordedResults(path);
  assert.equal(rows.length, 2);
  assert.equal(rows[0]?.id, "chat/0000");
  assert.equal(rows[0]?.metadata.caseId, "sam-example");
  assert.equal(rows[0]?.metadata.index, 0);
  assert.equal(rows[1]?.id, "chat-judge/0000");
  assert.equal(rows[1]?.assertions[0]?.name, "chat factuality");
});

test("assertionLabel keeps the label of eve 1.x's `<kind> [<label>]` name", () => {
  assert.equal(assertionLabel("score [hard:judge-check]"), "hard:judge-check");
  assert.equal(
    assertionLabel("score [counted:journal-right]"),
    "counted:journal-right"
  );
  // eve 0.x names, and names that only look close, stay as they are.
  assert.equal(assertionLabel("hard:judge-check"), "hard:judge-check");
  assert.equal(assertionLabel("chat factuality"), "chat factuality");
  assert.equal(assertionLabel("score []"), "score []");
});

test("the recorder saves the label, and rows saved with eve's name read back by label", () => {
  const path = join(
    mkdtempSync(join(tmpdir(), "sage-eval-results-")),
    "eval-results.jsonl"
  );
  const reporter = sageEvalRecorder(path);
  reporter.onEvalComplete(
    sampleResult({
      assertions: [
        {
          errored: false,
          name: "score [hard:judge-check]",
          passed: true,
          score: 1,
          severity: "gate",
        },
      ],
      id: "judge-check/replies/0000",
    })
  );
  // A row an earlier recorder saved with eve's full name.
  appendFileSync(
    path,
    `${JSON.stringify({
      assertions: [
        { name: "score [hard:judge-check]", passed: false, severity: "gate" },
      ],
      completedAt: "2026-11-30T08:10:00.000Z",
      id: "judge-check/replies/0001",
      metadata: {},
      startedAt: "2026-11-30T08:09:00.000Z",
      verdict: "failed",
    })}\n`
  );
  const rows = loadRecordedResults(path);
  assert.deepEqual(
    rows.map((row) => row.assertions[0]?.name),
    ["hard:judge-check", "hard:judge-check"]
  );
});

test("loadRecordedResults throws on a malformed line", () => {
  const path = join(
    mkdtempSync(join(tmpdir(), "sage-eval-results-")),
    "eval-results.jsonl"
  );
  const reporter = sageEvalRecorder(path);
  reporter.onEvalComplete(sampleResult({ id: "chat/0000" }));
  appendFileSync(path, "not-json\n");
  assert.throws(() => loadRecordedResults(path), notValidJSONPattern);
});

function sampleResult(overrides: Partial<EveEvalResult> = {}): EveEvalResult {
  return {
    assertions: overrides.assertions ?? [
      {
        errored: false,
        name: "succeeded",
        passed: true,
        score: 1,
        severity: "gate",
      },
    ],
    completedAt: overrides.completedAt ?? "2026-09-16T22:00:01.000Z",
    error: overrides.error,
    id: overrides.id ?? "chat/0000",
    result: {
      data: "ok",
      derived: {
        interactions: [],
        messageCount: 1,
        models: [],
        parked: false,
        reasoningBlockCount: 0,
        skillLoads: [],
        subagentCallCount: 0,
        subagentCalls: [],
        toolCallCount: 0,
        toolCalls: [],
      },
      events: [],
      reply: "ok",
      sessionEnded: false,
      status: "completed",
      traceContexts: [],
    },
    skipReason: overrides.skipReason,
    startedAt: overrides.startedAt ?? "2026-09-16T22:00:00.000Z",
    verdict: overrides.verdict ?? "passed",
  };
}

function sampleContext(
  metadata: Record<string, unknown>
): EveEvalCompleteContext {
  return {
    evaluation: {
      _tag: "EveEval",
      id: "chat/0000",
      metadata,
      test() {
        // The recorder only reads the evaluation's metadata.
      },
    },
    target: {
      capabilities: { devRoutes: true },
      kind: "local",
      url: "http://127.0.0.1:0",
    },
    traceContexts: [],
  };
}
