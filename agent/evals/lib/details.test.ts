import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  appendJudgeCall,
  appendPromptParts,
  loadJudgeCalls,
  loadPromptParts,
  loadTurnDetails,
  promptHashOf,
  resultsPathOf,
  sideFilesOf,
  writeTurnDetails,
} from "./details.ts";
import type { JudgeCallRow } from "./schema.ts";
import type { TimedEvent } from "./turn.ts";

const BASE = Date.parse("2026-11-09T10:00:00.000Z");

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "sage-details-"));
}

function event(
  type: string,
  offsetMs: number,
  data: Record<string, unknown> = {}
): TimedEvent {
  return { data, meta: { at: new Date(BASE + offsetMs).toISOString() }, type };
}

const CALL: JudgeCallRow = {
  callId: "call-1",
  costUsd: 0.002,
  durationMs: 12,
  label: "reply engaged/chat/1",
  model: "acme/judge-1",
  parts: [promptHashOf("the journal")],
  ref: { itemId: "engaged/chat/1", repeat: 1, turnIndex: 1 },
  schemaName: "reply_grade",
  startedAt: "2026-11-09T10:00:00.000Z",
  system: promptHashOf("the rubric"),
  thinking: "I check the reply against the journal.",
  usage: { inputTokens: 100, outputTokens: 20 },
};

/** A call with no item, such as a head-to-head comparison. */
const UNLINKED: JudgeCallRow = {
  callId: "call-2",
  durationMs: 3,
  label: "a comparison with no item",
  model: "acme/judge-1",
  parts: [],
  schemaName: "head_to_head",
  startedAt: "2026-11-09T10:00:00.000Z",
  system: promptHashOf("the rubric"),
};

test("the side files sit beside the results file, named from it", () => {
  assert.deepEqual(sideFilesOf("/run/setups/abc/sam/chat.results.jsonl"), {
    judgeCalls: "/run/setups/abc/sam/chat.judge-calls.jsonl",
    promptParts: "/run/setups/abc/sam/chat.prompt-parts.jsonl",
    turnDetails: "/run/setups/abc/sam/chat.turn-details.jsonl",
  });
  assert.equal(
    sideFilesOf("/run/person.jsonl").judgeCalls,
    "/run/person.judge-calls.jsonl"
  );
});

test("the results path comes from the pass variable, and an empty one is none", () => {
  assert.equal(
    resultsPathOf({ SAGE_EVAL_RESULTS: "/run/chat.results.jsonl" }),
    "/run/chat.results.jsonl"
  );
  assert.equal(resultsPathOf({ SAGE_EVAL_RESULTS: " " }), undefined);
  assert.equal(resultsPathOf({}), undefined);
});

test("without a results path, a turn is not written and nothing throws", () => {
  assert.doesNotThrow(() =>
    writeTurnDetails({ itemId: "engaged/chat/1", repeat: 1 }, 1, [], {})
  );
});

test("a turn is written beside the results with its index, and reads back", () => {
  const results = join(tempDir(), "chat.results.jsonl");
  writeTurnDetails(
    { itemId: "engaged/chat/1", repeat: 1 },
    1,
    [
      event("model.started", 10, { attempt: 0, modelId: "qwen3:8b" }),
      event("content.completed", 400, {
        kind: "text",
        partId: "t1",
        phase: "reply",
        value: "Hello.",
      }),
      event("turn.settled", 500, { outcome: "completed" }),
    ],
    { SAGE_EVAL_RESULTS: results }
  );
  const rows = loadTurnDetails(sideFilesOf(results).turnDetails);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].itemId, "engaged/chat/1");
  assert.equal(rows[0].repeat, 1);
  assert.equal(rows[0].turnIndex, 1);
  assert.deepEqual(rows[0].parts, [
    { kind: "text", partId: "t1", phase: "reply", text: "Hello." },
  ]);
  assert.deepEqual(rows[0].timeline, [
    { atMs: 0, attempt: 0, modelId: "qwen3:8b", type: "model.started" },
    {
      atMs: 390,
      kind: "text",
      partId: "t1",
      phase: "reply",
      type: "content.completed",
    },
  ]);
});

test("a judge call is written with its ref, and reads back the same", () => {
  const results = join(tempDir(), "grade.results.jsonl");
  appendJudgeCall(results, CALL);
  appendJudgeCall(results, UNLINKED);
  const rows = loadJudgeCalls(sideFilesOf(results).judgeCalls);
  assert.deepEqual(rows, [CALL, UNLINKED]);
});

test("each prompt part is written once per file, and a new file gets it again", () => {
  const results = join(tempDir(), "grade.results.jsonl");
  const context = { hash: promptHashOf("the journal"), text: "the journal" };
  const rubric = { hash: promptHashOf("the rubric"), text: "the rubric" };
  appendPromptParts(results, [rubric, context]);
  appendPromptParts(results, [context, rubric]);
  assert.deepEqual(loadPromptParts(sideFilesOf(results).promptParts), [
    rubric,
    context,
  ]);

  const other = join(tempDir(), "grade.results.jsonl");
  appendPromptParts(other, [context]);
  assert.deepEqual(loadPromptParts(sideFilesOf(other).promptParts), [context]);
});

test("a row that does not match its schema is skipped, and the rows around it are read", (t) => {
  const warnings = t.mock.method(console, "warn", () => undefined);
  const results = join(tempDir(), "grade.results.jsonl");
  const path = sideFilesOf(results).judgeCalls;
  writeFileSync(
    path,
    [
      JSON.stringify(CALL),
      '{"callId": "torn',
      JSON.stringify({ callId: "missing-fields" }),
      JSON.stringify({ ...CALL, callId: "call-3" }),
      "",
    ].join("\n")
  );
  const rows = loadJudgeCalls(path);
  assert.deepEqual(
    rows.map((row) => row.callId),
    ["call-1", "call-3"]
  );
  assert.equal(warnings.mock.callCount(), 2);
});

test("an append that cannot be written is reported and does not throw", (t) => {
  const warnings = t.mock.method(console, "warn", () => undefined);
  const blocker = join(tempDir(), "not-a-folder");
  writeFileSync(blocker, "a file, not a folder");
  assert.doesNotThrow(() =>
    appendJudgeCall(join(blocker, "chat.results.jsonl"), CALL)
  );
  assert.equal(warnings.mock.callCount(), 1);
});
