import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import {
  type CallRef,
  detailsFileName,
  type JudgeCallRow,
  parseReportDetails,
  parseSweepFile,
  type TurnDetailRow,
} from "../../evals/lib/schema.ts";
import {
  assembleDetails,
  assembleSweepSummary,
  writeReports,
} from "./report.ts";
import { tempDir } from "./test-fixtures.ts";

const SWEEP = "2026-11-10T031500Z-smoke";
const SETUP = "0123456789";
const PERSON = "sam";

const RUBRIC_HASH = "aaaaaaaaaaaaaaaa";
const SHEET_HASH = "bbbbbbbbbbbbbbbb";
const CONVERSATION_HASH = "cccccccccccccccc";
const UNUSED_HASH = "dddddddddddddddd";

function judgeCall(
  callId: string,
  ref: CallRef | undefined,
  parts: string[] = [SHEET_HASH]
): JudgeCallRow {
  return {
    callId,
    durationMs: 5,
    label: `call ${callId}`,
    model: "acme/judge-1",
    parts,
    ...(ref === undefined ? {} : { ref }),
    schemaName: "reply_grade",
    startedAt: "2026-11-10T03:15:00.000Z",
    system: RUBRIC_HASH,
  };
}

const REPLY_TURN: TurnDetailRow = {
  itemId: "sam/chat/1",
  parts: [{ kind: "text", partId: "t1", phase: "reply", text: "Hello." }],
  repeat: 1,
  timeline: [{ atMs: 0, modelId: "qwen3:8b", type: "model.started" }],
  turnIndex: 1,
};

function detailsOf() {
  return assembleDetails({
    judgeCalls: [
      judgeCall("c-reply", { itemId: "sam/chat/1", repeat: 1, turnIndex: 1 }),
      // The same call again, from a second file, is kept once.
      judgeCall("c-reply", { itemId: "sam/chat/1", repeat: 1, turnIndex: 1 }),
      judgeCall("c-conv", { itemId: "sam/conversation/x", repeat: 1 }, [
        CONVERSATION_HASH,
      ]),
      judgeCall("c-fact", { itemId: "sam/fact/1", repeat: 1 }),
      // A call with no item has nothing in the report to sit under.
      judgeCall("c-none", undefined),
      // The simulated user's call for the person's turn, which has no turn details.
      judgeCall("c-user", {
        itemId: "sam/conversation/x",
        repeat: 1,
        turnIndex: 2,
      }),
    ],
    person: PERSON,
    promptParts: [
      { hash: RUBRIC_HASH, text: "The rubric." },
      { hash: SHEET_HASH, text: "The fact sheet and journal." },
      { hash: CONVERSATION_HASH, text: "The conversation." },
      { hash: UNUSED_HASH, text: "No call uses this." },
    ],
    setupId: SETUP,
    sweepId: SWEEP,
    turnDetails: [REPLY_TURN],
  });
}

test("assembleDetails puts a turn's parts, timeline, and calls under the turn", () => {
  const details = detailsOf();
  assert.equal(details.schemaVersion, 1);
  assert.equal(details.sweepId, SWEEP);
  assert.equal(details.setupId, SETUP);
  assert.equal(details.person, PERSON);
  assert.deepEqual(details.items["sam/chat/1#1"], {
    calls: [],
    turns: {
      "1": {
        calls: ["c-reply"],
        parts: REPLY_TURN.parts,
        timeline: REPLY_TURN.timeline,
      },
    },
  });
});

test("assembleDetails lists a call about the whole item in the item, and keeps each call once", () => {
  const details = detailsOf();
  assert.deepEqual(Object.keys(details.calls).sort(), [
    "c-conv",
    "c-fact",
    "c-reply",
    "c-user",
  ]);
  assert.deepEqual(details.items["sam/conversation/x#1"].calls, ["c-conv"]);
  assert.deepEqual(details.items["sam/conversation/x#1"].turns["2"], {
    calls: ["c-user"],
    parts: [],
    timeline: [],
  });
});

test("assembleDetails includes the person-pass calls, under the item each one grades", () => {
  const details = detailsOf();
  assert.deepEqual(details.items["sam/fact/1#1"], {
    calls: ["c-fact"],
    turns: {},
  });
});

test("assembleDetails keeps only the prompt parts the calls use", () => {
  const details = detailsOf();
  assert.deepEqual(
    Object.keys(details.promptParts).sort(),
    [RUBRIC_HASH, SHEET_HASH, CONVERSATION_HASH].sort()
  );
  assert.equal(details.promptParts[SHEET_HASH], "The fact sheet and journal.");
});

test("writeReports writes each details file beside the reports, named by sweep, setup, and person", (t) => {
  const dir = tempDir(t);
  const details = detailsOf();
  const summary = assembleSweepSummary({
    actual: { costUsd: null, hours: null },
    estimate: { costUsd: 0, hours: 0 },
    judgeCheck: { misses: [], passed: true },
    reports: [],
    sweep: parseSweepFile({}),
    sweepFile: "smoke.yaml",
    sweepId: SWEEP,
  });
  const written = writeReports(dir, [], summary, [details]);
  const name = detailsFileName(SWEEP, SETUP, PERSON);
  assert.equal(name, `${SWEEP}__${SETUP}__${PERSON}.details.json`);
  assert.ok(written.includes(join(dir, name)));
  assert.deepEqual(
    parseReportDetails(JSON.parse(readFileSync(join(dir, name), "utf8"))),
    details
  );
});
