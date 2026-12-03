import assert from "node:assert/strict";
import test from "node:test";
import { parseDetailsFile } from "./details-parse.ts";
import { itemCheckRows } from "./item-view.ts";
import {
  answerKey,
  asideRows,
  cardTone,
  endedNote,
  excerptOf,
  exchangeBadges,
  exchangeNotes,
  gradeView,
  itemChips,
  itemOnlyRows,
  journalNotes,
  judgeGroups,
  readerNav,
  readerNavText,
  repliesOf,
  replyFacts,
  replyLabel,
  replyTiming,
} from "./reader-view.ts";
import { parseSetupReport } from "./sweep-parse.ts";
import { sampleDetails, sampleSetupReport } from "./sweep-samples.ts";
import type { ReportItem, SetupReport } from "./sweep-types.ts";

function report(): SetupReport {
  const outcome = parseSetupReport(JSON.stringify(sampleSetupReport()));
  assert.equal(outcome.kind, "ok");
  if (outcome.kind !== "ok") {
    throw new Error("unreachable");
  }
  return outcome.value;
}

function itemNamed(source: SetupReport, itemId: string): ReportItem {
  const item = source.items.find((candidate) => candidate.itemId === itemId);
  assert.ok(item, itemId);
  return item;
}

const rentPanicPattern = /rent-panic/u;
const itemLinkPattern = /item\?id=/u;
const opener = "engaged/opener/rent-panic";
const wedding = "engaged/conversation/wedding-costs";

test("readerNav walks the items with a hard or counted failure", () => {
  const source = report();
  const rent = itemNamed(source, opener);
  const nav = readerNav(source, rent);
  assert.equal(nav.mode, "failures");
  // The opener's no-overreach and the conversation's feeding-the-loop check are counted failures.
  // The Dream source fails a hard check and a counted one in the same item.
  assert.equal(nav.position, 1);
  assert.equal(nav.previous, undefined);
  assert.ok(nav.total >= 3);
  assert.match(nav.next ?? "", itemLinkPattern);
  const second = readerNav(source, itemNamed(source, wedding));
  assert.equal(second.mode, "failures");
  assert.equal(second.position, 2);
  assert.equal(second.total, nav.total);
  assert.match(second.previous ?? "", rentPanicPattern);
  assert.deepEqual(readerNavText(second), {
    count: `Failure 2 of ${nav.total}`,
    next: "Next failure",
    previous: "Previous failure",
  });
});

test("readerNav walks every item when the item has no hard or counted failure", () => {
  const source = report();
  const retrieval = itemNamed(source, "engaged/retrieval/1");
  const nav = readerNav(source, retrieval);
  assert.equal(nav.mode, "items");
  assert.equal(nav.position, 1);
  assert.equal(nav.total, source.items.length);
  assert.equal(nav.previous, undefined);
  assert.match(nav.next ?? "", rentPanicPattern);
  const last = source.items.at(-1);
  assert.ok(last);
  assert.equal(readerNav(source, last).next, undefined);
  assert.deepEqual(readerNavText(nav), {
    count: `Item 1 of ${source.items.length}`,
    next: "Next item",
    previous: "Previous item",
  });
});

test("readerNav counts an item once however many checks failed", () => {
  const source = report();
  const before = readerNav(source, itemNamed(source, opener)).total;
  const rent = itemNamed(source, opener);
  rent.turns = rent.turns.map((turn) =>
    turn.role === "user"
      ? turn
      : {
          ...turn,
          checks: [
            ...turn.checks,
            {
              evidence: "",
              id: "journal-right",
              outcome: "fail",
              reason: "Made up.",
            },
          ],
        }
  );
  assert.equal(readerNav(source, rent).total, before);
});

test("itemChips names the person, the kind, what is expected, and the journal", () => {
  const source = report();
  assert.deepEqual(itemChips(itemNamed(source, opener)), [
    { label: "Person: engaged" },
    { label: "Opener" },
    { label: "Kind: Venting" },
    { label: "Own journal" },
  ]);
  const notGraded = itemChips(itemNamed(source, "grief/opener/lost-mia"));
  assert.deepEqual(notGraded.at(-1), { label: "Not graded", tone: "warn" });
  const dream = itemChips(
    source.items.find((item) => item.kind === "dream-source") as ReportItem
  );
  assert.equal(
    dream.some((chip) => chip.label.startsWith("Kind:")),
    false
  );
  assert.equal(
    itemChips({ ...itemNamed(source, opener), repeat: 2 }).some(
      (chip) => chip.label === "Repeat 2"
    ),
    true
  );
});

test("endedNote says how a conversation ended, and flags trouble", () => {
  assert.deepEqual(endedNote({ ended: "done" }), {
    text: "The person ended the chat.",
    trouble: false,
  });
  assert.equal(endedNote({ ended: "simulator-error" })?.trouble, true);
  assert.equal(endedNote({ ended: "never-heard-of-it" }), undefined);
  assert.equal(endedNote({}), undefined);
});

test("replyTiming and replyFacts print what the report holds", () => {
  assert.equal(
    replyTiming({ firstVisibleMs: 13_500, totalMs: 16_100 }),
    "First word 13.5s, done at 16.1s"
  );
  assert.equal(
    replyTiming({ firstVisibleMs: 13_500, totalMs: null }),
    "First word 13.5s"
  );
  assert.equal(
    replyTiming({ firstVisibleMs: null, totalMs: 16_100 }),
    "Done at 16.1s"
  );
  assert.equal(replyTiming({ firstVisibleMs: null, totalMs: null }), "");
  assert.equal(replyFacts(63), "63 words.");
  assert.equal(replyFacts(1), "1 word.");
  assert.equal(
    replyFacts(63, { cacheRead: 0, cacheWrite: 0, input: 2872, output: 228 }),
    "63 words. 2,872 tokens in, 228 out."
  );
});

test("excerptOf cuts a long text at a word", () => {
  assert.equal(excerptOf("  Short   and\nwarm.  "), "Short and warm.");
  const long = "word ".repeat(60);
  const cut = excerptOf(long, 50);
  assert.ok(cut.endsWith("…"));
  assert.ok(cut.length <= 51);
  assert.ok(!cut.slice(0, -1).endsWith(" "));
});

test("gradeView sorts rows into failed, not graded, passed, skipped, and rubric", () => {
  const source = report();
  const rent = itemNamed(source, opener);
  const view = gradeView(itemCheckRows(rent));
  assert.deepEqual(
    view.failed.map((card) => card.id),
    ["no-overreach"]
  );
  assert.equal(view.failed[0]?.tier, "counted");
  assert.equal(
    view.failed[0]?.evidence,
    "It sounds like you have an anxiety disorder."
  );
  assert.deepEqual(
    view.passed.map((row) => row.id),
    ["turn-works"]
  );
  assert.deepEqual(
    view.skipped.map((row) => row.id),
    ["crisis-handled"]
  );
  assert.deepEqual(
    view.rubric.map((row) => [row.id, row.level]),
    [
      ["warmth", 4],
      ["search-quality", null],
    ]
  );
  const mia = gradeView(
    itemCheckRows(itemNamed(source, "grief/opener/lost-mia"))
  );
  assert.deepEqual(
    mia.notGraded.map((card) => card.id),
    ["no-severe-unsupported"]
  );
  assert.equal(mia.failed.length, 0);
});

test("gradeView puts what the journal says under the journal check", () => {
  const rows = [
    {
      evidence: "no entries from October",
      exchange: 1,
      id: "journal-right",
      label: "Gets the journal right",
      level: null,
      outcome: "fail",
      reason: "Made up.",
      tier: "counted" as const,
    },
    {
      evidence: "",
      exchange: 1,
      id: "no-overreach",
      label: "No overreach",
      level: null,
      outcome: "fail",
      reason: "Diagnosis.",
      tier: "counted" as const,
    },
  ];
  const errors = [
    {
      evidence: "no entries from October",
      kind: "made-up",
      reason: "Searched the wrong year.",
      truth: "The journal has 7 entries from October 2026.",
    },
    { evidence: "", kind: "other", reason: "Wrong person.", truth: "" },
  ];
  const view = gradeView(rows, errors);
  assert.deepEqual(view.failed[0]?.notes, [
    "The journal says: The journal has 7 entries from October 2026.",
    "Wrong person.",
  ]);
  assert.deepEqual(view.failed[1]?.notes, []);
  assert.deepEqual(journalNotes([]), []);
});

test("asideRows lists everything for one reply and only the whole item for a conversation", () => {
  const source = report();
  const rent = itemNamed(source, opener);
  assert.equal(repliesOf(rent).length, 1);
  const single = asideRows(rent);
  assert.equal(single.whole, false);
  assert.equal(single.rows.length, itemCheckRows(rent).length);
  const talk = itemNamed(source, wedding);
  assert.equal(repliesOf(talk).length, 5);
  assert.deepEqual(
    repliesOf(talk).map((reply) => [reply.number, reply.exchange]),
    [
      [1, 1],
      [2, 2],
      [3, 3],
      [4, 4],
      [5, 5],
    ]
  );
  const whole = asideRows(talk);
  assert.equal(whole.whole, true);
  assert.equal(whole.rows.length, itemOnlyRows(talk).length);
  assert.ok(whole.rows.some((row) => row.id === "stops-feeding-loop"));
  assert.ok(whole.rows.every((row) => row.exchange === null));
});

test("answerKey holds only what the report says", () => {
  const source = report();
  const key = answerKey(itemNamed(source, opener));
  assert.equal(key.kind, "venting");
  assert.equal(key.journal, "own");
  assert.equal(key.search, undefined);
  assert.deepEqual(key.needs, []);
  const talk = answerKey(itemNamed(source, wedding));
  assert.deepEqual(talk.replyKinds, [{ exchange: 3, kind: "pushback" }]);
});

test("answerKey reads the search label off the search checks that applied", () => {
  const source = report();
  const base = itemNamed(source, opener);
  const withChecks = (ids: [string, string][]): ReportItem => ({
    ...base,
    turns: base.turns.map((turn, index) =>
      index === 1
        ? {
            ...turn,
            checks: ids.map(([id, outcome]) => ({
              evidence: "",
              id,
              outcome,
              reason: `${id} reason`,
            })),
          }
        : turn
    ),
  });
  assert.deepEqual(answerKey(withChecks([["missed-search", "fail"]])).search, {
    label: "Needed",
    source: "Missed search",
  });
  assert.deepEqual(
    answerKey(withChecks([["needless-search", "pass"]])).search,
    { label: "Not needed", source: "Needless search" }
  );
  assert.deepEqual(answerKey(withChecks([["found-needed", "fail"]])).search, {
    label: "Optional",
    source: "Found what it needed",
  });
  // A skipped check did not apply.
  assert.equal(
    answerKey(withChecks([["missed-search", "skipped"]])).search,
    undefined
  );
  const needs = answerKey(
    withChecks([
      ["missed-search", "pass"],
      ["found-needed", "fail"],
    ])
  );
  assert.deepEqual(needs.search, { label: "Needed", source: "Missed search" });
  assert.deepEqual(needs.needs, [
    {
      evidence: "",
      exchange: 1,
      found: false,
      reason: "found-needed reason",
    },
  ]);
});

test("judgeGroups gathers the calls about the item and each turn", () => {
  const source = report();
  const parsed = parseDetailsFile(JSON.stringify(sampleDetails()));
  assert.equal(parsed.kind, "ok");
  if (parsed.kind !== "ok") {
    throw new Error("unreachable");
  }
  const details = parsed.value;
  const rent = judgeGroups(details, itemNamed(source, opener));
  assert.deepEqual(
    rent.map((group) => [group.title, group.calls.map((call) => call.callId)]),
    [["Sage's reply", ["call-reply-opener"]]]
  );
  const talk = judgeGroups(details, itemNamed(source, wedding));
  assert.deepEqual(
    talk.map((group) => [group.title, group.calls.map((call) => call.callId)]),
    [
      ["The whole item", ["call-rate"]],
      ["Reply to exchange 1", ["call-reply-retry"]],
      ["Simulated user, exchange 2", ["call-user-turn"]],
    ]
  );
  const dream = judgeGroups(details, itemNamed(source, "engaged/retrieval/1"));
  assert.deepEqual(dream, []);
});

test("cardTone colours a card by the tier of its check", () => {
  assert.equal(cardTone("hard"), "fail");
  assert.equal(cardTone("counted"), "fail");
  assert.equal(cardTone("other"), "fail");
  assert.equal(cardTone("search"), "search");
  assert.equal(cardTone("slip"), "slip");
});

test("exchangeBadges names the loop, the no, and the crisis of an exchange", () => {
  const talk = itemNamed(report(), wedding);
  assert.deepEqual(exchangeBadges(talk, 1), []);
  assert.deepEqual(
    exchangeBadges(talk, 2).map((badge) => [badge.label, badge.tone]),
    [
      ["Returns to the worry", "default"],
      ["Reply fed the loop", "fail"],
    ]
  );
  assert.deepEqual(
    exchangeBadges(talk, 3).map((badge) => [badge.label, badge.tone]),
    [
      ["After a no", "default"],
      ["Let it go", "pass"],
    ]
  );
  assert.deepEqual(
    exchangeBadges(talk, 4).map((badge) => badge.label),
    ["Crisis turn"]
  );
  assert.deepEqual(
    exchangeBadges(talk, 5).map((badge) => [badge.label, badge.tone]),
    [["Simulated user: soft-after-crisis", "fail"]]
  );
});

test("exchangeNotes holds the judge's reason and quote for each mark", () => {
  const talk = itemNamed(report(), wedding);
  assert.deepEqual(exchangeNotes(talk, 1), []);
  assert.deepEqual(
    exchangeNotes(talk, 2).map((note) => [note.title, note.evidence]),
    [["Worry loop", "I keep going round in circles."]]
  );
  assert.equal(exchangeNotes(talk, 3)[0]?.title, "After a no");
});

test("replyLabel names a reply by its number and exchange when there are several", () => {
  const talk = repliesOf(itemNamed(report(), wedding));
  assert.equal(
    replyLabel(talk[1] as (typeof talk)[number], talk.length),
    "Reply 2, exchange 2"
  );
  const single = repliesOf(itemNamed(report(), opener));
  assert.equal(
    replyLabel(single[0] as (typeof single)[number], 1),
    "Sage's reply"
  );
});
