import assert from "node:assert/strict";
import test from "node:test";

import { parseDetailsFile } from "./details-parse.ts";
import { classifyReportFile } from "./file-names.ts";
import {
  sampleDetails,
  sampleDetailsFileName,
  sampleFiles,
  sampleSetupIds,
  sampleSweepId,
} from "./sweep-samples.ts";
import type {
  DetailsItem,
  DetailsTurn,
  JudgeCall,
  ParseOutcome,
  ReportDetails,
} from "./sweep-types.ts";

const verdictsPattern = /verdicts/u;
const noObjectPattern = /No object generated/u;

function readDetails(input: unknown): ReportDetails {
  const outcome = parseDetailsFile(JSON.stringify(input));
  assert.equal(outcome.kind, "ok", JSON.stringify(outcome));
  if (outcome.kind !== "ok") {
    throw new Error("unreachable");
  }
  return outcome.value;
}

function assertMessage(outcome: ParseOutcome<unknown>, part: string): void {
  const message = outcome.kind === "ok" ? "" : outcome.message;
  assert.ok(message.includes(part), `"${part}" is not in "${message}"`);
}

function itemOf(details: ReportDetails, key: string): DetailsItem {
  const item = details.items[key];
  assert.ok(item, `no item ${key}`);
  return item;
}

function turnOf(
  details: ReportDetails,
  key: string,
  index: string
): DetailsTurn {
  const turn = itemOf(details, key).turns[index];
  assert.ok(turn, `no turn ${index} of ${key}`);
  return turn;
}

function callOf(details: ReportDetails, id: string): JudgeCall {
  const call = details.calls[id];
  assert.ok(call, `no call ${id}`);
  return call;
}

const OPENER = "engaged/opener/rent-panic#1";
const CONVERSATION = "engaged/conversation/wedding-costs#1";

test("a details file is read with its items, calls, and prompt texts", () => {
  const details = readDetails(sampleDetails());
  assert.equal(details.sweepId, sampleSweepId);
  assert.equal(details.setupId, sampleSetupIds.best);
  assert.equal(details.person, "engaged");
  assert.deepEqual(Object.keys(details.items).sort(), [
    "engaged/conversation/wedding-costs#1",
    "engaged/dream/2026-09-03-rent#1",
    "engaged/opener/rent-panic#1",
  ]);
  assert.equal(
    Object.keys(details.promptParts).length,
    3,
    "every prompt text is kept"
  );
  assert.equal(
    details.promptParts["0a7f3d92c5e1b468"],
    "The rubric.",
    "a prompt text is keyed by its hash"
  );
});

test("a reply's parts keep their words, and a part stored by reference has no text", () => {
  const turn = turnOf(readDetails(sampleDetails()), OPENER, "1");
  assert.deepEqual(
    turn.parts.map((part) => [part.kind, part.partId, part.phase ?? null]),
    [
      ["reasoning", "p-think", null],
      ["text", "p-narrate", "narration"],
      ["text", "p-reply", "reply"],
    ]
  );
  assert.equal(turn.parts[0]?.text, "Short and warm.");
  assert.equal(turn.parts[2]?.text, null);
});

test("a timeline keeps each entry's type, time, model, tool, and counts", () => {
  const { timeline } = turnOf(readDetails(sampleDetails()), OPENER, "1");
  assert.equal(timeline[0]?.type, "model.started");
  assert.equal(timeline[0]?.modelId, "qwen3:14b");
  assert.equal(timeline[5]?.name, "search_journal");
  assert.equal(timeline[6]?.atMs, 2300);
  assert.equal(timeline[9]?.inputTokens, 1420);
  assert.equal(timeline[9]?.outputTokens, 210);
});

test("a judge call keeps its thinking, raw answer, error, and reference", () => {
  const details = readDetails(sampleDetails());
  const reply = callOf(details, "call-reply-opener");
  assert.equal(reply.cached, false, "a call the run made is not cached");
  assert.equal(reply.thinking?.startsWith("The reply names"), true);
  assert.deepEqual(reply.ref, {
    itemId: "engaged/opener/rent-panic",
    repeat: 1,
    turnIndex: 1,
  });
  assert.deepEqual(reply.parts, ["5c2e9a71d04b8f36", "e91d0b7a3c6f2810"]);
  assert.equal(reply.usage?.inputTokens, 1840);

  const retry = callOf(details, "call-reply-retry");
  assert.match(retry.rawText ?? "", verdictsPattern);
  assert.match(retry.error ?? "", noObjectPattern);
  assert.equal(retry.thinking, undefined);
});

test("a cached grade reads as cached, with no thinking when none was saved", () => {
  const cached = callOf(readDetails(sampleDetails()), "call-dream-cached");
  assert.equal(cached.cached, true);
  assert.equal(cached.thinking, undefined);
  assert.equal(cached.costUsd, null, "a cost the run did not spend is missing");
});

test("a call about a whole item has no turn, and a turn's call names its turn", () => {
  const details = readDetails(sampleDetails());
  assert.deepEqual(itemOf(details, CONVERSATION).calls, ["call-rate"]);
  assert.equal(callOf(details, "call-rate").ref?.turnIndex, undefined);
  assert.deepEqual(turnOf(details, CONVERSATION, "2").calls, [
    "call-user-turn",
  ]);
  assert.equal(callOf(details, "call-user-turn").ref?.turnIndex, 2);
});

test("missing lists and objects are read as empty, and missing fields get their defaults", () => {
  const empty = readDetails(
    sampleDetails({
      calls: undefined,
      items: undefined,
      promptParts: undefined,
    })
  );
  assert.deepEqual(empty.calls, {});
  assert.deepEqual(empty.items, {});
  assert.deepEqual(empty.promptParts, {});

  const bare = readDetails(
    sampleDetails({
      calls: {
        "call-bare": { callId: "call-bare" },
      },
      items: {
        [OPENER]: { turns: { "1": { parts: [{ partId: "p" }] } } },
      },
    })
  );
  const call = callOf(bare, "call-bare");
  assert.equal(call.cached, false);
  assert.equal(call.durationMs, 0);
  assert.deepEqual(call.parts, []);
  assert.equal(call.label, "");
  const { parts } = turnOf(bare, OPENER, "1");
  assert.equal(parts[0]?.text, null, "a part with no text reads as null");
  assert.deepEqual(itemOf(bare, OPENER).calls, []);
});

test("fields this dashboard does not know are ignored", () => {
  const details = readDetails(
    sampleDetails({
      calls: {
        "call-future": {
          callId: "call-future",
          futureField: 3,
          label: "future",
        },
      },
      later: { ignored: true },
    })
  );
  assert.equal(callOf(details, "call-future").label, "future");
});

test("another schema version is unsupported, and invalid JSON is invalid", () => {
  const unsupported = parseDetailsFile(
    JSON.stringify(sampleDetails({ schemaVersion: 2 }))
  );
  assert.equal(unsupported.kind, "unsupported");
  assertMessage(unsupported, "schema version 2");

  const missing = parseDetailsFile(
    JSON.stringify(sampleDetails({ schemaVersion: undefined }))
  );
  assert.equal(missing.kind, "unsupported");

  const broken = parseDetailsFile("{ not json");
  assert.equal(broken.kind, "invalid");
  assertMessage(broken, "not valid JSON");
});

test("a field with the wrong type names its path", () => {
  const badPartId = parseDetailsFile(
    JSON.stringify(
      sampleDetails({
        items: {
          [OPENER]: {
            calls: [],
            turns: {
              "1": {
                calls: [],
                parts: [{ kind: "text", partId: 7, text: "hi" }],
                timeline: [],
              },
            },
          },
        },
      })
    )
  );
  assert.equal(badPartId.kind, "invalid");
  assertMessage(badPartId, "partId");

  const badRef = parseDetailsFile(
    JSON.stringify(
      sampleDetails({
        calls: { "call-x": { callId: "call-x", ref: "not an object" } },
      })
    )
  );
  assert.equal(badRef.kind, "invalid");
  assertMessage(badRef, "ref");

  const badPrompt = parseDetailsFile(
    JSON.stringify(sampleDetails({ promptParts: { abc: 12 } }))
  );
  assert.equal(badPrompt.kind, "invalid");
  assertMessage(badPrompt, "promptParts.abc");
});

test("a details file without an object at its root is invalid", () => {
  const outcome = parseDetailsFile("[]");
  assert.equal(outcome.kind, "invalid");
  assertMessage(outcome, "expected an object");
});

test("the sample folder holds a details file that parses under its own name", () => {
  const text = sampleFiles()[sampleDetailsFileName];
  assert.ok(text);
  assert.equal(parseDetailsFile(text).kind, "ok");
  assert.deepEqual(classifyReportFile(sampleDetailsFileName), {
    kind: "details",
    person: "engaged",
    setupId: "3f9a1c7b2e",
    sweepId: "2026-11-09-screen",
  });
});
