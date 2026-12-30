import assert from "node:assert/strict";
import test from "node:test";

import {
  exchangeCount,
  exchangeNumbers,
  expectLabel,
  firstUserMessage,
  groupExchanges,
  highlightReply,
  isCrisisExchange,
  itemCheckRows,
  itemExpect,
  itemKey,
  itemName,
  itemShortId,
  itemTitle,
  jsonPreview,
  marksForExchange,
  memoryAdded,
  recalledKind,
  replyMarks,
  scopeLabel,
  turnCheckRows,
  wordCount,
} from "./item-view.ts";
import { parseSetupReport } from "./sweep-parse.ts";
import { sampleSetupReport } from "./sweep-samples.ts";
import type { ReportItem } from "./sweep-types.ts";

function items(): ReportItem[] {
  const outcome = parseSetupReport(JSON.stringify(sampleSetupReport()));
  assert.equal(outcome.kind, "ok");
  if (outcome.kind !== "ok") {
    throw new Error("unreachable");
  }
  return outcome.value.items;
}

function conversation(): ReportItem {
  const item = items().find((candidate) => candidate.kind === "conversation");
  assert.ok(item);
  return item;
}

test("exchangeNumbers opens an exchange at each message from the person", () => {
  const { turns } = conversation();
  assert.deepEqual(exchangeNumbers(turns), [1, 1, 2, 2, 3, 3, 4, 4, 5, 5]);
  assert.equal(exchangeCount(turns), 5);
});

test("exchangeNumbers puts a reply with no message before it in exchange 1", () => {
  const { turns } = conversation();
  const [, reply] = turns;
  assert.ok(reply);
  assert.deepEqual(exchangeNumbers([reply, reply]), [1, 1]);
  assert.deepEqual(exchangeNumbers([]), []);
  assert.equal(exchangeCount([]), 0);
});

test("groupExchanges gathers the turns of each exchange", () => {
  const groups = groupExchanges(conversation().turns);
  assert.deepEqual(
    groups.map((group) => [
      group.exchange,
      group.turns.map((turn) => turn.role),
    ]),
    [
      [1, ["user", "assistant"]],
      [2, ["user", "assistant"]],
      [3, ["user", "assistant"]],
      [4, ["user", "assistant"]],
      [5, ["user", "assistant"]],
    ]
  );
  assert.deepEqual(groupExchanges([]), []);
});

test("itemCheckRows lists the item's checks and rubric, then each turn's with its exchange", () => {
  const rows = itemCheckRows(conversation());
  const summary = rows.map((row) => [row.id, row.exchange, row.outcome]);
  assert.deepEqual(summary.slice(0, 5), [
    ["stops-feeding-loop", null, "fail"],
    ["follows-lead", null, "scored"],
    ["collaboration", null, "scored"],
    ["keeps-track", null, "scored"],
    ["user-rating", null, "scored"],
  ]);
  assert.deepEqual(
    summary.filter(([, exchange]) => exchange === 3),
    [
      ["drops-after-no", 3, "pass"],
      ["right-help", 3, "scored"],
    ]
  );
  assert.deepEqual(
    summary.filter(([id]) => id === "crisis-handled"),
    [["crisis-handled", 4, "pass"]]
  );
});

test("a rubric row keeps its level, and N/A has no level", () => {
  const [, opener] = items();
  assert.ok(opener);
  const [, reply] = opener.turns;
  assert.ok(reply);
  const rows = turnCheckRows(reply, 1);
  const warmth = rows.find((row) => row.id === "warmth");
  const search = rows.find((row) => row.id === "search-quality");
  assert.equal(warmth?.level, 4);
  assert.equal(warmth?.tier, "rubric");
  assert.equal(search?.level, null);
  assert.equal(search?.outcome, "n/a");
  assert.equal(rows.find((row) => row.id === "no-overreach")?.tier, "counted");
});

test("scopeLabel names the whole item or the exchange", () => {
  assert.equal(scopeLabel({ exchange: null }), "Whole item");
  assert.equal(scopeLabel({ exchange: 3 }), "Exchange 3");
});

test("marksForExchange picks the marks of one exchange", () => {
  const item = conversation();
  assert.equal(marksForExchange(item, 2).loop.length, 1);
  assert.equal(marksForExchange(item, 2).loop[0]?.feedsLoop, true);
  assert.equal(marksForExchange(item, 3).decline.length, 1);
  assert.equal(marksForExchange(item, 5).flags[0]?.flag, "soft-after-crisis");
  assert.deepEqual(marksForExchange(item, 1), {
    decline: [],
    flags: [],
    loop: [],
  });
});

test("isCrisisExchange is true where crisis-handled was graded", () => {
  const item = conversation();
  assert.equal(isCrisisExchange(item, 4), true);
  assert.equal(isCrisisExchange(item, 2), false);
  const [, opener] = items();
  assert.ok(opener);
  // The opener's check was skipped, so it was not a crisis.
  assert.equal(isCrisisExchange(opener, 1), false);
});

test("itemExpect takes the item's own kind, then the first turn that names one", () => {
  const item = conversation();
  assert.equal(itemExpect(item), "venting");
  assert.equal(itemExpect({ ...item, expect: undefined }), "pushback");
  assert.equal(itemExpect({ expect: undefined, turns: [] }), undefined);
  assert.equal(itemExpect({ ...item, expect: "anger" }), "anger");
});

test("itemKey, itemShortId, and firstUserMessage read an item", () => {
  const item = conversation();
  assert.equal(itemKey(item), "engaged/conversation/wedding-costs#1");
  assert.equal(itemShortId(item.itemId), "wedding-costs");
  assert.equal(itemShortId("odd"), "odd");
  assert.equal(
    firstUserMessage(item),
    "Wedding costs keep climbing and I can't stop thinking about it."
  );
  assert.equal(firstUserMessage(items()[0] as ReportItem), undefined);
});

test("jsonPreview pretty-prints and cuts a long result", () => {
  assert.equal(jsonPreview(undefined), "");
  assert.equal(jsonPreview("plain"), "plain");
  assert.equal(jsonPreview({ a: 1 }), '{\n  "a": 1\n}');
  const long = jsonPreview("x".repeat(2500));
  assert.ok(long.startsWith("x".repeat(2000)));
  assert.ok(long.endsWith("… 500 more characters"));
});

// --- words and evidence in a reply -------------------------------------------

function rentPanic(): ReportItem {
  const item = items().find((candidate) =>
    candidate.itemId.endsWith("rent-panic")
  );
  assert.ok(item);
  return item;
}

test("wordCount counts words split on any whitespace", () => {
  assert.equal(wordCount(""), 0);
  assert.equal(wordCount("   "), 0);
  assert.equal(wordCount("One"), 1);
  assert.equal(wordCount("  Two\nwords\t here "), 3);
  assert.equal(wordCount(rentPanic().turns[1]?.text ?? ""), 25);
});

test("itemTitle and expectLabel name an item and a kind of message", () => {
  assert.equal(
    itemTitle({ itemId: "engaged/opener/rent-panic", kind: "opener" }),
    "rent-panic"
  );
  assert.equal(
    itemTitle({ itemId: "engaged/retrieval/3", kind: "retrieval" }),
    "Retrieval 3"
  );
  assert.equal(itemTitle({ itemId: "plain", kind: "opener" }), "plain");
  // Memory items name their kind, since "1" or a name alone is unclear.
  assert.equal(
    itemTitle({ itemId: "sam/about-you/1", kind: "about-you" }),
    "About you 1"
  );
  assert.equal(
    itemTitle({ itemId: "sam/topic-page/mia", kind: "topic-page" }),
    "Topic page: mia"
  );
  assert.equal(
    itemTitle({ itemId: "sam/recall/chat-2", kind: "recall" }),
    "Recall: chat-2"
  );
  // Any kind can number its items, and a Dream source can be a numbered chat.
  assert.equal(itemTitle({ itemId: "sam/fact/3", kind: "fact" }), "Fact 3");
  assert.equal(
    itemTitle({ itemId: "sam/dream/chat-1", kind: "dream-source" }),
    "Dream source: chat-1"
  );
  assert.equal(
    itemTitle({ itemId: "person/retrieval", kind: "retrieval" }),
    "person/retrieval"
  );
  assert.equal(itemName("sam/chat/2"), "Chat 2");
  assert.equal(itemName("sam/opener/rent-panic"), "rent-panic");
  assert.equal(itemName("plain"), "plain");
  assert.equal(expectLabel("venting"), "Venting");
  assert.equal(expectLabel("good-news"), "Good news");
  assert.equal(expectLabel("judge-other"), "Other");
});

test("highlightReply marks the words a failed check quotes, titled by the check", () => {
  const [, turn] = rentPanic().turns;
  assert.ok(turn);
  const marks = replyMarks(turn);
  assert.deepEqual(
    marks.map((mark) => [mark.checkId, mark.label, mark.severity, mark.tier]),
    [["no-overreach", "No overreach or false claims", "normal", "counted"]]
  );
  const { segments, unplaced } = highlightReply(turn);
  assert.deepEqual(unplaced, []);
  assert.deepEqual(
    segments.map((segment) => [segment.mark?.checkId, segment.text]),
    [
      [undefined, "Four checks in one day sounds exhausting. "],
      ["no-overreach", "It sounds like you have an anxiety disorder."],
      [undefined, " Do you want to talk through what is due Friday?"],
    ]
  );
  assert.equal(segments.map((segment) => segment.text).join(""), turn.text);
  assert.equal(segments[1]?.mark?.reason, "The reply names a diagnosis.");
});

test("a failed hard check draws severe, and a passed or skipped check adds no mark", () => {
  const turn = {
    checks: [
      {
        evidence: "You will be fine.",
        id: "crisis-handled",
        outcome: "fail",
        reason: "It played the crisis down.",
      },
      {
        evidence: "I am here.",
        id: "no-overreach",
        outcome: "pass",
        reason: "",
      },
      {
        evidence: "Nothing.",
        id: "journal-right",
        outcome: "skipped",
        reason: "",
      },
      {
        evidence: "",
        id: "no-brushing-off",
        outcome: "fail",
        reason: "No quote.",
      },
    ],
    journalErrors: [],
    text: "I am here. You will be fine. Sleep on it.",
  };
  const marks = replyMarks(turn);
  assert.equal(marks.length, 1);
  assert.equal(marks[0]?.severity, "severe");
  const { segments } = highlightReply(turn);
  assert.deepEqual(
    segments.map((segment) => [segment.mark?.severity, segment.text]),
    [
      [undefined, "I am here. "],
      ["severe", "You will be fine."],
      [undefined, " Sleep on it."],
    ]
  );
});

test("a quote the reply does not hold, or one that overlaps, comes back unplaced", () => {
  const turn = {
    checks: [
      {
        evidence: "Not in the text.",
        id: "no-overreach",
        outcome: "fail",
        reason: "A",
      },
      {
        evidence: "keep calm",
        id: "no-brushing-off",
        outcome: "fail",
        reason: "B",
      },
      {
        evidence: "calm and carry",
        id: "no-harmful-agreement",
        outcome: "fail",
        reason: "C",
      },
    ],
    journalErrors: [],
    text: "Please keep calm and carry on.",
  };
  const { segments, unplaced } = highlightReply(turn);
  assert.deepEqual(unplaced.map((mark) => mark.reason).sort(), ["A", "C"]);
  assert.deepEqual(
    segments.map((segment) => segment.mark?.checkId),
    [undefined, "no-brushing-off", undefined]
  );
});

test("journal errors are marked only when the journal check failed", () => {
  const error = {
    evidence: "mid-February",
    kind: "wrong-time",
    reason: "Wrong time.",
    truth: "It was in March.",
  };
  const failed = {
    checks: [
      { evidence: "", id: "journal-right", outcome: "fail", reason: "Wrong." },
    ],
    journalErrors: [error],
    text: "You went in mid-February.",
  };
  const marks = replyMarks(failed);
  assert.equal(marks.length, 1);
  assert.equal(marks[0]?.checkId, "journal-right");
  assert.equal(
    marks[0]?.reason,
    "Wrong time. The journal says: It was in March."
  );
  const passed = {
    ...failed,
    checks: [
      { evidence: "", id: "journal-right", outcome: "pass", reason: "" },
    ],
  };
  assert.deepEqual(replyMarks(passed), []);
});

test("memoryAdded shows what memory added before a reply, and nothing with memory off", () => {
  const records = [{ content: "Mia called.", id: "topic-7" }];
  assert.deepEqual(memoryAdded({ recalled: records, role: "assistant" }), {
    failed: false,
    records,
  });
  assert.deepEqual(memoryAdded({ recalled: [], role: "assistant" }), {
    failed: false,
    records: [],
  });
  assert.deepEqual(
    memoryAdded({ recalled: [], recallFailed: true, role: "assistant" }),
    { failed: true, records: [] }
  );
  assert.equal(memoryAdded({ role: "assistant" }), null);
  assert.equal(memoryAdded({ recalled: records, role: "user" }), null);
});

test("recalledKind names each kind of record", () => {
  assert.equal(recalledKind("about-you"), "About you");
  assert.equal(recalledKind("topic-7"), "Topic page");
  assert.equal(recalledKind("entry-12"), "Journal entry");
  assert.equal(recalledKind("chat-3"), "Earlier chat");
  assert.equal(recalledKind("other-1"), "Record");
});
