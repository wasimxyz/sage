import assert from "node:assert/strict";
import test from "node:test";

import {
  joinThoughtSeconds,
  sameThoughtSeconds,
  thoughtSeconds,
} from "./thought-times.ts";

const at = (second: number) =>
  new Date(Date.UTC(2026, 10, 27, 10, 0, second)).toISOString();

const sessionStarted = {
  data: {},
  meta: { at: at(0) },
  type: "session.started",
};

function modelStarted(runId: string, second: number) {
  return {
    data: { attempt: 0, modelId: "qwen3.5:9b", runId },
    meta: { at: at(second) },
    type: "model.started",
  };
}

function completed(
  runId: string,
  partId: string,
  second: number,
  kind = "reasoning"
) {
  return {
    data: { kind, partId, phase: "narration", runId, value: "Hmm." },
    meta: { at: at(second) },
    type: "content.completed",
  };
}

test("a thinking part's time runs from its step's start to its end", () => {
  const times = thoughtSeconds([
    sessionStarted,
    modelStarted("run_1", 2),
    completed("run_1", "run_1.0", 9),
    completed("run_1", "run_1.1", 12, "text"),
    modelStarted("run_2", 14),
    completed("run_2", "run_2.0", 15),
  ]);
  assert.deepEqual(
    [...times],
    [
      ["run_1.0", 7],
      ["run_2.0", 1],
    ]
  );
});

test("a retried step times from its last start", () => {
  const times = thoughtSeconds([
    modelStarted("run_1", 2),
    modelStarted("run_1", 6),
    completed("run_1", "run_1.0", 9),
  ]);
  assert.equal(times.get("run_1.0"), 3);
});

test("a part with no start or no time gets no time", () => {
  const times = thoughtSeconds([
    completed("run_1", "run_1.0", 9),
    modelStarted("run_2", 2),
    { ...completed("run_2", "run_2.0", 9), meta: {} },
  ]);
  assert.equal(times.size, 0);
});

test("a part id in two sessions of one log gets no time", () => {
  const times = thoughtSeconds([
    sessionStarted,
    modelStarted("v26_3", 2),
    completed("v26_3", "v26_3.0", 5),
    modelStarted("v26_8", 6),
    completed("v26_8", "v26_8.0", 8),
    sessionStarted,
    modelStarted("v26_3", 20),
    completed("v26_3", "v26_3.0", 24),
  ]);
  assert.deepEqual([...times], [["v26_8.0", 2]]);
});

test("joined times drop a part id both sides hold", () => {
  const joined = joinThoughtSeconds(
    new Map([
      ["a", 1],
      ["b", 2],
    ]),
    new Map([
      ["b", 3],
      ["c", 4],
    ])
  );
  assert.deepEqual(
    [...joined],
    [
      ["a", 1],
      ["c", 4],
    ]
  );
});

test("sameThoughtSeconds compares every time", () => {
  assert.equal(
    sameThoughtSeconds(new Map([["a", 1]]), new Map([["a", 1]])),
    true
  );
  assert.equal(
    sameThoughtSeconds(new Map([["a", 1]]), new Map([["a", 2]])),
    false
  );
  assert.equal(sameThoughtSeconds(new Map([["a", 1]]), new Map()), false);
});
