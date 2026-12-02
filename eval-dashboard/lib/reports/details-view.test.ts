import assert from "node:assert/strict";
import test from "node:test";

import { parseDetailsFile } from "./details-parse.ts";
import {
  callsNamed,
  detailsOfTurn,
  itemCallsOf,
  promptTextOf,
  thinkingPartsOf,
  timelineLineOf,
  tokenTotals,
  toolArgsText,
  toolNamesOf,
  toolResultFirstLine,
  turnIndexOf,
  whatSageDid,
} from "./details-view.ts";
import { parseSetupReport } from "./sweep-parse.ts";
import { sampleDetails, sampleSetupReport } from "./sweep-samples.ts";
import type { ReportDetails, TimelineEntry } from "./sweep-types.ts";

function readDetails(): ReportDetails {
  const outcome = parseDetailsFile(JSON.stringify(sampleDetails()));
  assert.equal(outcome.kind, "ok", JSON.stringify(outcome));
  if (outcome.kind !== "ok") {
    throw new Error("unreachable");
  }
  return outcome.value;
}

const opener = { itemId: "engaged/opener/rent-panic", repeat: 1 };
const conversation = {
  itemId: "engaged/conversation/wedding-costs",
  repeat: 1,
};

test("a report turn's position maps to its index in the transcript row", () => {
  assert.equal(turnIndexOf({ position: 1 }), 0);
  assert.equal(turnIndexOf({ position: 2 }), 1);
});

test("detailsOfTurn finds a reply's parts, timeline, and calls by its position", () => {
  const view = detailsOfTurn(readDetails(), opener, { position: 2 });
  assert.deepEqual(
    view.calls.map((call) => call.callId),
    ["call-reply-opener"]
  );
  assert.deepEqual(
    view.parts.map((part) => part.partId),
    ["p-think", "p-narrate", "p-reply"]
  );
  assert.equal(view.timeline[0]?.type, "model.started");
  assert.equal(view.promptParts["0a7f3d92c5e1b468"], "The rubric.");
});

test("detailsOfTurn finds the simulated user's calls for the person's turn", () => {
  const view = detailsOfTurn(readDetails(), conversation, { position: 3 });
  assert.deepEqual(
    view.calls.map((call) => call.callId),
    ["call-user-turn"]
  );
  assert.deepEqual(view.parts, []);
  assert.deepEqual(view.timeline, []);
});

test("detailsOfTurn gives empty lists for a turn the file holds nothing for", () => {
  const view = detailsOfTurn(readDetails(), opener, { position: 1 });
  assert.deepEqual(view.calls, []);
  assert.deepEqual(view.parts, []);
  assert.deepEqual(view.timeline, []);
  assert.equal(Object.keys(view.promptParts).length, 3);

  const unknown = detailsOfTurn(
    readDetails(),
    { itemId: "engaged/opener/not-in-the-file", repeat: 1 },
    { position: 2 }
  );
  assert.deepEqual(unknown.calls, []);
});

test("itemCallsOf returns the calls about the whole item, once", () => {
  const details = readDetails();
  assert.deepEqual(
    itemCallsOf(details, conversation).map((call) => call.callId),
    ["call-rate"]
  );
  assert.deepEqual(itemCallsOf(details, opener), []);
});

test("callsNamed leaves out an id the file does not hold", () => {
  const calls = callsNamed(readDetails(), ["missing", "call-dream-cached"]);
  assert.deepEqual(
    calls.map((call) => call.callId),
    ["call-dream-cached"]
  );
});

test("thinkingPartsOf keeps the reasoning and the narration, and not the reply", () => {
  const { parts } = detailsOfTurn(readDetails(), opener, { position: 2 });
  assert.deepEqual(
    thinkingPartsOf(parts).map((part) => part.partId),
    ["p-think", "p-narrate"]
  );
});

test("a missing prompt text is null", () => {
  assert.equal(promptTextOf("0000000000000000", {}), null);
  assert.equal(promptTextOf("constructor", {}), null);
  assert.equal(promptTextOf("abc", { abc: "text" }), "text");
});

test("timelineLineOf says what each event was, in words", () => {
  const timeline: TimelineEntry[] = [
    { atMs: 0, modelId: "qwen3:14b", type: "model.started" },
    { atMs: 10, attempt: 1, modelId: "qwen3:14b", type: "model.started" },
    { atMs: 20, attempt: 1, type: "model.retried" },
    {
      atMs: 30,
      finishReason: "stop",
      outcome: "completed",
      type: "model.settled",
    },
    {
      atMs: 40,
      callId: "call-1",
      name: "search_journal",
      type: "call.requested",
    },
    { atMs: 50, callId: "call-1", outcome: "completed", type: "call.settled" },
    { atMs: 60, inputTokens: 1420, outputTokens: 210, type: "usage.recorded" },
    { atMs: 70, kind: "reasoning", partId: "p", type: "content.delta" },
    {
      atMs: 80,
      kind: "text",
      partId: "q",
      phase: "narration",
      type: "content.completed",
    },
    {
      atMs: 90,
      kind: "text",
      partId: "r",
      phase: "reply",
      type: "content.completed",
    },
    { atMs: 95, kind: "text", partId: "r", type: "content.delta" },
    { atMs: 99, type: "call.settled" },
  ];
  const names = toolNamesOf(timeline);
  const lines = timeline.map((entry) => timelineLineOf(entry, names));
  assert.deepEqual(lines, [
    "Model started · qwen3:14b",
    "Model started · qwen3:14b · try 2",
    "Model retried · try 2",
    "Model finished · stop · completed",
    "Tool called · search_journal",
    "Tool finished · search_journal · completed",
    "Tokens · 1420 in · 210 out",
    "Started writing reasoning",
    "Finished writing narration",
    "Finished writing reply text",
    "Started writing reply text",
    "Tool finished",
  ]);
});

// --- what Sage did -----------------------------------------------------------

function openerReply() {
  const outcome = parseSetupReport(JSON.stringify(sampleSetupReport()));
  assert.equal(outcome.kind, "ok");
  if (outcome.kind !== "ok") {
    throw new Error("unreachable");
  }
  const item = outcome.value.items.find((candidate) =>
    candidate.itemId.endsWith("rent-panic")
  );
  const turn = item?.turns[1];
  assert.ok(item && turn);
  return { item, turn };
}

test("whatSageDid lists the thinking, narration, tool call, and reply with their times", () => {
  const { item, turn } = openerReply();
  const view = detailsOfTurn(readDetails(), item, turn);
  const did = whatSageDid(view, turn);
  assert.deepEqual(
    did.steps.map((step) => [step.kind, step.atMs, step.durationMs]),
    [
      ["thinking", 180, 1720],
      ["narration", 1920, 20],
      ["tool", 1950, 350],
      ["reply", 2350, 240],
    ]
  );
  assert.equal(did.steps[0]?.text, "Short and warm.");
  assert.equal(did.steps[1]?.text, "Let me check the journal.");
  assert.deepEqual(did.steps[2]?.tool, {
    args: 'limit: 5, query: "rent due Friday"',
    name: "search_journal",
    outcome: "completed",
    result: "3 entries match.",
  });
  // The details file holds the reply by reference, so its words come from the report.
  assert.equal(did.steps[3]?.text, turn.text);
  assert.deepEqual(did.tokens, {
    cacheRead: 0,
    cacheWrite: 0,
    input: 1420,
    output: 210,
  });
});

test("whatSageDid falls back to the report's tool calls, with no times, when the details file has none", () => {
  const { turn } = openerReply();
  const did = whatSageDid(undefined, turn);
  assert.deepEqual(did.steps, [
    {
      atMs: null,
      durationMs: null,
      kind: "tool",
      tool: {
        args: 'limit: 5, query: "rent due Friday"',
        name: "search_journal",
        outcome: "completed",
        result: "3 entries match.",
      },
    },
  ]);
  assert.equal(did.tokens, undefined);
  const empty = whatSageDid({ parts: [], timeline: [] }, turn);
  assert.equal(empty.steps.length, 1);
});

test("whatSageDid keeps a tool the report does not hold, and a call that failed", () => {
  const timeline: TimelineEntry[] = [
    { atMs: 10, callId: "c1", name: "journal__read", type: "call.requested" },
    { atMs: 90, callId: "c1", outcome: "failed", type: "call.settled" },
    {
      atMs: 100,
      callId: "c2",
      name: "journal__search",
      type: "call.requested",
    },
  ];
  const did = whatSageDid({ parts: [], timeline }, { text: "", toolCalls: [] });
  assert.deepEqual(
    did.steps.map((step) => [
      step.tool?.name,
      step.tool?.outcome,
      step.durationMs,
    ]),
    [
      ["journal__read", "failed", 80],
      ["journal__search", "completed", null],
    ]
  );
  assert.equal(did.steps[0]?.tool?.args, "");
  assert.equal(did.steps[0]?.tool?.result, "");
});

test("tokenTotals sums the usage entries of a timeline", () => {
  const timeline: TimelineEntry[] = [
    { atMs: 1, inputTokens: 100, outputTokens: 10, type: "usage.recorded" },
    { atMs: 2, type: "model.settled" },
    {
      atMs: 3,
      cacheReadTokens: 40,
      cacheWriteTokens: 5,
      inputTokens: 200,
      outputTokens: 30,
      type: "usage.recorded",
    },
  ];
  assert.deepEqual(tokenTotals(timeline), {
    cacheRead: 40,
    cacheWrite: 5,
    input: 300,
    output: 40,
  });
  assert.equal(tokenTotals([{ atMs: 0, type: "model.started" }]), undefined);
});

test("toolArgsText and toolResultFirstLine make short lines", () => {
  assert.equal(toolArgsText(undefined), "");
  assert.equal(toolArgsText("plain"), "plain");
  assert.equal(
    toolArgsText({ from: "2026-10-01", n: 3, tags: ["a"] }),
    'from: "2026-10-01", n: 3, tags: ["a"]'
  );
  assert.equal(
    toolArgsText({ query: "x".repeat(200) }).length,
    "query: ".length + 80
  );
  assert.equal(toolResultFirstLine(undefined), "");
  assert.equal(toolResultFirstLine("\n\nThree hits.\nsecond"), "Three hits.");
  assert.equal(toolResultFirstLine({ hits: [1] }), '{"hits":[1]}');
});
