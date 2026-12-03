import assert from "node:assert/strict";
import test from "node:test";

import { itemOutcome, pairable, pairItems } from "./compare.ts";
import {
  sampleMarks,
  sampleMarksText,
  sampleSetupIds,
  sampleSweepFiles,
  sampleSweepId,
} from "./sweep-samples.ts";
import type { SetupReport } from "./sweep-types.ts";
import { parsedSweep, reportOf } from "./test-support.ts";
import {
  buildComparePair,
  buildExport,
  buildFixedPairs,
  buildReaderMark,
  buildSuggestedMark,
  type ChatRow,
  coverageByExpect,
  coverageWarnings,
  exportCounts,
  exportFileName,
  exportJsonl,
  filterMarks,
  firstReply,
  markCounts,
  markId,
  markPeople,
  markSourceLabel,
  marksOfItem,
  type PairRow,
  parseExportFormat,
  parseHoldout,
  parseMarkLine,
  parseMarks,
  parseMarkTab,
  removeMarkText,
  replyRubricMean,
  savedComparePairs,
  serializeMark,
  suggestedReplies,
  type TrainingMark,
  upsertMarksText,
} from "./training.ts";

const parsed = parsedSweep(sampleSweepFiles(), sampleSweepId);
const best = reportOf(parsed, sampleSetupIds.best);
const steady = reportOf(parsed, sampleSetupIds.steady);
const now = new Date("2026-12-01T10:00:00.000Z");

const rentPanic = "engaged/opener/rent-panic";
const wedding = "engaged/conversation/wedding-costs";

function reports(sweepId: string, setupId: string): SetupReport | undefined {
  return [best, steady].find(
    (report) => report.sweepId === sweepId && report.setupId === setupId
  );
}

function marks(): TrainingMark[] {
  return parseMarks(sampleMarksText());
}

function mark(overrides: Partial<TrainingMark> = {}): TrainingMark {
  const base = {
    expect: "venting",
    itemId: rentPanic,
    markedAt: "2026-12-01T10:00:00.000Z",
    person: "engaged",
    repeat: 1,
    setupId: sampleSetupIds.best,
    source: "reader" as const,
    sweepId: sampleSweepId,
    turn: 2,
    type: "good" as const,
    ...overrides,
  };
  return { ...base, id: markId(base) };
}

function built(result: ReturnType<typeof buildReaderMark>): TrainingMark {
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) {
    throw new Error("unreachable");
  }
  return result.mark;
}

test("a mark's id names the reply it is about", () => {
  assert.equal(
    markId({
      itemId: rentPanic,
      repeat: 2,
      setupId: "3f9a1c7b2e",
      sweepId: "2026-11-09-screen",
      turn: 4,
    }),
    "2026-11-09-screen~3f9a1c7b2e~engaged/opener/rent-panic~r2~t4"
  );
});

test("the sample marks read back, and every id is the reply's own", () => {
  const read = marks();
  assert.equal(read.length, sampleMarks().length);
  assert.deepEqual(markCounts(read), {
    bad: 1,
    good: 4,
    pair: 2,
    sweeps: 1,
    total: 7,
  });
  const lines = sampleMarks();
  read.forEach((one, index) => {
    assert.equal(one.id, lines[index]?.id);
  });
});

test("a mark is written with its keys in a fixed order and read back the same", () => {
  for (const one of marks()) {
    const line = serializeMark(one);
    assert.deepEqual(parseMarkLine(line), one);
  }
  const line = serializeMark(
    mark({ better: "Try this.", type: "pair" } as Partial<TrainingMark>)
  );
  assert.deepEqual(Object.keys(JSON.parse(line) as object), [
    "id",
    "type",
    "sweepId",
    "setupId",
    "itemId",
    "repeat",
    "turn",
    "person",
    "expect",
    "source",
    "better",
    "markedAt",
  ]);
});

test("a mark keeps better and against only on a pair, and better wins", () => {
  const good = serializeMark(
    mark({ better: "No.", type: "good" } as Partial<TrainingMark>)
  );
  assert.equal(JSON.parse(good).better, undefined);
  const both = parseMarkLine(
    JSON.stringify({
      ...JSON.parse(serializeMark(mark({ better: "Yes.", type: "pair" }))),
      against: { setupId: "x", sweepId: "y" },
    })
  );
  assert.equal(both?.better, "Yes.");
  assert.equal(both?.against, undefined);
});

test("a line that is not a mark is skipped, and a pair needs a better reply or another side", () => {
  const good = serializeMark(mark());
  const text = [
    "not json",
    JSON.stringify([1]),
    JSON.stringify({ ...JSON.parse(good), type: "great" }),
    JSON.stringify({ ...JSON.parse(good), turn: 0 }),
    JSON.stringify({ ...JSON.parse(good), sweepId: "" }),
    JSON.stringify({ ...JSON.parse(good), type: "pair" }),
    good,
  ].join("\n");
  assert.equal(parseMarks(text).length, 1);
});

test("a mark with fields missing is filled in, and what it does not know is ignored", () => {
  const read = parseMarkLine(
    JSON.stringify({
      itemId: "a/opener/b",
      repeat: 1,
      setupId: "s",
      surprise: true,
      sweepId: "w",
      turn: 2,
      type: "bad",
    })
  );
  assert.deepEqual(read, {
    against: undefined,
    better: undefined,
    expect: "",
    id: "w~s~a/opener/b~r1~t2",
    itemId: "a/opener/b",
    markedAt: "",
    person: "",
    repeat: 1,
    setupId: "s",
    source: "reader",
    sweepId: "w",
    turn: 2,
    type: "bad",
  });
});

test("saving a mark replaces the line of its reply and adds a new one at the end", () => {
  const first = mark();
  const second = mark({ turn: 4 });
  let text = upsertMarksText("", [first, second]);
  assert.equal(text.split("\n").filter(Boolean).length, 2);
  const changed = mark({ type: "bad" });
  text = upsertMarksText(text, [changed]);
  const lines = text.split("\n").filter(Boolean);
  assert.equal(lines.length, 2);
  assert.equal(parseMarkLine(lines[0] ?? "")?.type, "bad");
  assert.equal(parseMarkLine(lines[1] ?? "")?.turn, 4);
  assert.ok(text.endsWith("\n"));
});

test("saving keeps lines it cannot read exactly as they were, and drops a repeated line", () => {
  const first = mark();
  const odd = '{"this":"is not a mark"}';
  const raw = `${odd}\n${serializeMark(first)}\n${serializeMark(first)}\n`;
  const text = upsertMarksText(raw, [mark({ type: "bad" })]);
  const lines = text.split("\n").filter(Boolean);
  assert.equal(lines.length, 2);
  assert.equal(lines[0], odd);
  assert.equal(parseMarkLine(lines[1] ?? "")?.type, "bad");
});

test("unmarking removes one reply's line and nothing else", () => {
  const first = mark();
  const second = mark({ turn: 4 });
  const odd = "not json";
  const raw = `${odd}\n${serializeMark(first)}\n${serializeMark(second)}\n`;
  const text = removeMarkText(raw, first.id);
  assert.equal(text, `${odd}\n${serializeMark(second)}\n`);
  assert.equal(removeMarkText(serializeMark(first), first.id), "");
  assert.equal(removeMarkText(raw, "nothing"), raw);
  // An id the file does not hold leaves the text as it was, blank lines and
  // all, so Unmark writes nothing.
  const spaced = `${serializeMark(first)}\n\n${serializeMark(second)}\r\n`;
  assert.equal(removeMarkText(spaced, "nothing"), spaced);
});

test("marking a reply checks the report holds it", () => {
  const good = built(
    buildReaderMark({
      itemId: rentPanic,
      now,
      repeat: 1,
      report: best,
      source: "reader",
      turn: 2,
      type: "good",
    })
  );
  assert.equal(
    good.id,
    `${sampleSweepId}~${sampleSetupIds.best}~${rentPanic}~r1~t2`
  );
  assert.equal(good.person, "engaged");
  assert.equal(good.expect, "venting");
  assert.equal(good.markedAt, now.toISOString());
  assert.equal(good.source, "reader");
  const refusals = [
    { itemId: "engaged/opener/nothing", repeat: 1, turn: 2 },
    { itemId: rentPanic, repeat: 3, turn: 2 },
    { itemId: rentPanic, repeat: 1, turn: 1 },
    { itemId: rentPanic, repeat: 1, turn: 9 },
  ];
  for (const refusal of refusals) {
    const result = buildReaderMark({
      ...refusal,
      now,
      report: best,
      source: "reader",
      type: "good",
    });
    assert.deepEqual(result, {
      message: "This reply is not in the report.",
      ok: false,
    });
  }
});

test("a mark takes the kind of message from the turn first, then the item", () => {
  const pushback = built(
    buildReaderMark({
      itemId: wedding,
      now,
      repeat: 1,
      report: best,
      source: "reader",
      turn: 6,
      type: "bad",
    })
  );
  assert.equal(pushback.expect, "pushback");
  const opener = built(
    buildReaderMark({
      itemId: wedding,
      now,
      repeat: 1,
      report: best,
      source: "reader",
      turn: 2,
      type: "bad",
    })
  );
  assert.equal(opener.expect, "venting");
});

test("a pair from a rewrite needs words, and trims them", () => {
  const input = {
    itemId: rentPanic,
    now,
    repeat: 1,
    report: best,
    source: "reader" as const,
    turn: 2,
    type: "pair" as const,
  };
  const empty = buildReaderMark({ ...input, better: "   " });
  assert.equal(empty.ok, false);
  assert.equal(buildReaderMark({ ...input }).ok, false);
  const long = buildReaderMark({ ...input, better: "a".repeat(20_001) });
  assert.equal(long.ok, false);
  const pair = built(buildReaderMark({ ...input, better: "  What is due?  " }));
  assert.equal(pair.type, "pair");
  assert.equal(pair.better, "What is due?");
});

test("an accepted suggestion is a good mark with the suggested source", () => {
  const accepted = built(
    buildSuggestedMark({
      itemId: rentPanic,
      now,
      repeat: 1,
      report: steady,
      turn: 2,
    })
  );
  assert.equal(accepted.type, "good");
  assert.equal(accepted.source, "suggested");
});

test("a compare pair prefers the side that passed, and sets it against the other side's first reply", () => {
  const pair = built(
    buildComparePair({
      a: best,
      b: steady,
      itemId: rentPanic,
      now,
      prefer: "b",
      repeat: 1,
    })
  );
  assert.equal(pair.type, "pair");
  assert.equal(pair.source, "compare");
  assert.equal(pair.setupId, sampleSetupIds.steady);
  assert.equal(pair.turn, 2);
  assert.deepEqual(pair.against, {
    setupId: sampleSetupIds.best,
    sweepId: sampleSweepId,
  });
  assert.equal(pair.better, undefined);
  // From the other direction the same item is Broke, and A is the one to prefer.
  const broke = built(
    buildComparePair({
      a: steady,
      b: best,
      itemId: rentPanic,
      now,
      prefer: "a",
      repeat: 1,
    })
  );
  assert.equal(broke.setupId, sampleSetupIds.steady);
  assert.equal(broke.id, pair.id);
});

test("a compare pair refuses the wrong side, an item both pass, and an item one side lacks", () => {
  const wrongSide = buildComparePair({
    a: best,
    b: steady,
    itemId: rentPanic,
    now,
    prefer: "a",
    repeat: 1,
  });
  assert.equal(wrongSide.ok, false);
  const bothPass = buildComparePair({
    a: steady,
    b: steady,
    itemId: rentPanic,
    now,
    prefer: "a",
    repeat: 1,
  });
  assert.equal(bothPass.ok, false);
  const lacking = buildComparePair({
    a: best,
    b: steady,
    itemId: "engaged/opener/jordan-update",
    now,
    prefer: "b",
    repeat: 1,
  });
  assert.equal(lacking.ok, false);
  const nothing = buildComparePair({
    a: best,
    b: steady,
    itemId: "engaged/opener/nothing",
    now,
    prefer: "b",
    repeat: 1,
  });
  assert.equal(nothing.ok, false);
});

test("saving every fixed item makes one pair for each item compare lists as Fixed", () => {
  // Fixed also holds Dream sources, which have no reply to set against another.
  const fixed = pairItems(best, steady).filter(
    (item) => itemOutcome(item) === "fixed" && pairable(item)
  );
  assert.equal(fixed.length, 2);
  const pairs = buildFixedPairs({ a: best, b: steady, now });
  assert.equal(pairs.length, fixed.length);
  for (const one of pairs) {
    assert.equal(one.setupId, sampleSetupIds.steady);
    assert.equal(one.source, "compare");
    assert.equal(one.against?.setupId, sampleSetupIds.best);
  }
  assert.deepEqual(buildFixedPairs({ a: steady, b: best, now }), []);
});

test("a reply's first words are its first turn that is not the person's and has text", () => {
  const item = best.items.find((one) => one.itemId === wedding);
  assert.ok(item);
  assert.equal(firstReply(item)?.turn.position, 2);
});

test("suggested replies score 4 or 5 on everything graded, fail no check, and are not marked", () => {
  const suggested = suggestedReplies(steady, new Set());
  assert.deepEqual(
    suggested.map((one) => [one.itemId, one.turn]),
    [[rentPanic, 2]]
  );
  const [first] = suggested;
  assert.equal(first?.rubricMean, 0.75);
  assert.equal(first?.person, "engaged");
  assert.deepEqual(suggestedReplies(best, new Set()), []);
  const taken = new Set([first?.sweepId ? markId(first) : ""]);
  assert.deepEqual(suggestedReplies(steady, taken), []);
});

test("a reply with a low score, a failed check, or a failed item is not suggested", () => {
  const item = steady.items.find((one) => one.itemId === rentPanic);
  assert.ok(item);
  const withLevel = (level: number): SetupReport => ({
    ...steady,
    items: [
      {
        ...item,
        turns: item.turns.map((turn) => ({
          ...turn,
          rubric: turn.rubric.map((row) => ({ ...row, level })),
        })),
      },
    ],
  });
  assert.equal(suggestedReplies(withLevel(5), new Set()).length, 1);
  assert.equal(suggestedReplies(withLevel(3), new Set()).length, 0);
  const failedReply: SetupReport = {
    ...steady,
    items: [
      {
        ...item,
        turns: item.turns.map((turn) => ({
          ...turn,
          checks: [
            { evidence: "", id: "no-overreach", outcome: "fail", reason: "" },
          ],
        })),
      },
    ],
  };
  assert.equal(suggestedReplies(failedReply, new Set()).length, 0);
  const failedItem: SetupReport = {
    ...steady,
    items: [
      {
        ...item,
        checks: [
          { evidence: "", id: "turn-works", outcome: "fail", reason: "" },
        ],
      },
    ],
  };
  assert.equal(suggestedReplies(failedItem, new Set()).length, 0);
});

test("a reply's rubric mean is the mean of its scores, or nothing", () => {
  const item = steady.items.find((one) => one.itemId === rentPanic);
  const reply = item?.turns.find((turn) => turn.role !== "user");
  assert.ok(reply);
  assert.equal(replyRubricMean(reply), 0.75);
  assert.equal(replyRubricMean({ ...reply, rubric: [] }), null);
});

test("coverage counts good examples, pairs, and bad ones for each kind of message", () => {
  const rows = coverageByExpect(marks());
  const venting = rows.find((row) => row.expect === "venting");
  assert.deepEqual(venting, {
    bad: 1,
    expect: "venting",
    good: 2,
    pair: 2,
    total: 5,
    usable: 4,
  });
  assert.equal(rows[0]?.expect, "venting");
  assert.deepEqual(
    rows.map((row) => row.expect),
    ["venting", "pushback", "question"]
  );
});

test("coverage warns about kinds under three examples, and lists known kinds with none", () => {
  const rows = coverageByExpect(marks(), ["crisis", "venting"]);
  assert.equal(rows.at(-1)?.expect, "crisis");
  assert.deepEqual(coverageWarnings(rows), [
    "Only 1 pushback example. Add more before training.",
    "Only 1 question example. Add more before training.",
    "No crisis example. Add some before training.",
  ]);
  assert.deepEqual(coverageWarnings(coverageByExpect([])), []);
  const bad = coverageByExpect([mark({ expect: "crisis", type: "bad" })]);
  assert.deepEqual(coverageWarnings(bad), [
    "No crisis example. Add some before training.",
  ]);
});

test("a mark with no kind of message counts as unknown", () => {
  const rows = coverageByExpect([mark({ expect: "" })]);
  assert.equal(rows[0]?.expect, "unknown");
});

test("the tabs filter the marks by type, and a bad tab name falls back to all", () => {
  const all = marks();
  assert.equal(filterMarks(all, "all").length, 7);
  assert.equal(filterMarks(all, "good").length, 4);
  assert.equal(filterMarks(all, "pair").length, 2);
  assert.equal(filterMarks(all, "bad").length, 1);
  assert.equal(parseMarkTab("pair"), "pair");
  assert.equal(parseMarkTab("nonsense"), "all");
  assert.equal(parseMarkTab(undefined), "all");
});

test("a mark says where it came from", () => {
  const [good, rewrite, compare, , , suggested] = marks();
  assert.equal(good && markSourceLabel(good), "Marked in reader");
  assert.equal(rewrite && markSourceLabel(rewrite), "Your rewrite");
  assert.equal(compare && markSourceLabel(compare), "Saved in compare");
  assert.equal(suggested && markSourceLabel(suggested), "Suggested, accepted");
});

test("an item's marks are found by turn, and compare pairs by item key", () => {
  const found = marksOfItem(marks(), {
    itemId: wedding,
    repeat: 1,
    setupId: sampleSetupIds.best,
    sweepId: sampleSweepId,
  });
  assert.deepEqual([...found.keys()].sort(), [4, 6]);
  const a = { setupId: sampleSetupIds.best, sweepId: sampleSweepId };
  const b = { setupId: sampleSetupIds.steady, sweepId: sampleSweepId };
  assert.deepEqual(savedComparePairs(marks(), a, b), [`${wedding}#1`]);
  assert.deepEqual(savedComparePairs(marks(), b, a), [`${wedding}#1`]);
  assert.deepEqual(
    savedComparePairs(marks(), a, { setupId: "other", sweepId: "other" }),
    []
  );
});

test("people with marks are listed with their counts, the most first", () => {
  assert.deepEqual(markPeople(marks()), [
    { count: 6, person: "engaged" },
    { count: 1, person: "grief" },
  ]);
});

function chatRows(
  options: Partial<Parameters<typeof buildExport>[0]["options"]> = {},
  list: readonly TrainingMark[] = marks()
) {
  return buildExport({
    marks: list,
    options: {
      format: "chat",
      holdout: new Set(),
      system: false,
      tools: false,
      ...options,
    },
    reports,
    systemPrompt: (report) => `Prompt of ${report.setup.prompt}.`,
  });
}

test("chat examples hold each good mark and the preferred side of each pair", () => {
  const result = chatRows();
  assert.equal(result.rows.length, 6);
  assert.equal(result.skipped, 0);
  assert.equal(result.leftOut, 0);
  const rows = result.rows as ChatRow[];
  // The rewrite: the conversation before the reply, then the better reply.
  const [, rewrite] = rows;
  assert.deepEqual(
    rewrite?.messages.map((message) => message.role),
    ["user", "assistant"]
  );
  assert.equal(
    rewrite?.messages.at(-1)?.content,
    "Four checks in one day sounds exhausting. What is due Friday, and how much of it is covered?"
  );
  // A good reply deep in a conversation carries what came before it.
  const [, , , deep] = rows;
  assert.deepEqual(
    deep?.messages.map((message) => message.role),
    ["user", "assistant", "user", "assistant", "user", "assistant"]
  );
  assert.equal(
    deep?.messages.at(-1)?.content,
    "That's fair. We can just talk. What is it like to say it out loud?"
  );
});

test("a compare pair gives the preferred reply as the answer", () => {
  const rows = chatRows().rows as ChatRow[];
  const [, , compare] = rows;
  assert.equal(
    compare?.messages.at(-1)?.content,
    "It sounds like the money is taking over your head. I'm here to hear it."
  );
});

test("preference pairs hold the pairs, with the prompt, the reply to prefer, and the reply to avoid", () => {
  const result = chatRows({ format: "pairs" });
  assert.equal(result.rows.length, 2);
  const [rewrite, compare] = result.rows as PairRow[];
  assert.deepEqual(
    rewrite?.prompt.map((message) => message.role),
    ["user"]
  );
  assert.equal(
    rewrite?.chosen[0]?.content,
    "Four checks in one day sounds exhausting. What is due Friday, and how much of it is covered?"
  );
  assert.ok(rewrite?.rejected[0]?.content.includes("anxiety disorder"));
  assert.equal(
    compare?.chosen[0]?.content,
    "It sounds like the money is taking over your head. I'm here to hear it."
  );
  assert.ok(compare?.rejected[0]?.content.startsWith("That sounds heavy."));
});

test("tool calls and their results come with the reply when asked for", () => {
  const without = chatRows({ format: "pairs" }).rows[0] as PairRow;
  assert.equal(without.rejected.length, 1);
  const withTools = chatRows({ format: "pairs", tools: true })
    .rows[0] as PairRow;
  assert.deepEqual(
    withTools.rejected.map((message) => message.role),
    ["assistant", "tool", "assistant"]
  );
  const [call, result, answer] = withTools.rejected;
  assert.equal(call?.content, "");
  assert.equal(call?.tool_calls?.length, 1);
  const first = call?.tool_calls?.[0];
  assert.equal(first?.type, "function");
  assert.equal(first?.function.name, "search_journal");
  assert.deepEqual(JSON.parse(first?.function.arguments ?? "{}"), {
    limit: 5,
    query: "rent due Friday",
  });
  assert.equal(result?.tool_call_id, first?.id);
  assert.equal(result?.name, "search_journal");
  assert.ok(result?.content.includes("Rent is due Friday"));
  assert.ok(answer?.content.includes("anxiety disorder"));
  // The chosen side is a rewrite, so it has no tool calls.
  assert.equal(withTools.chosen.length, 1);
});

test("an object tool result is written as JSON, and history keeps its own tool calls", () => {
  const rows = chatRows({ tools: true }).rows as ChatRow[];
  const [, , , deep] = rows;
  const roles = deep?.messages.map((message) => message.role);
  assert.deepEqual(roles, [
    "user",
    "assistant",
    "tool",
    "assistant",
    "user",
    "assistant",
    "user",
    "assistant",
  ]);
  const tool = deep?.messages[2];
  assert.deepEqual(JSON.parse(tool?.content ?? "null"), {
    hits: [{ entry: "venue-deposit", score: 0.82 }],
  });
  const ids = deep?.messages.flatMap(
    (message) => message.tool_calls?.map((call) => call.id) ?? []
  );
  assert.deepEqual(ids, ["call_1"]);
});

test("the system prompt goes first when asked for, and rows lose it when the file has changed", () => {
  const withSystem = chatRows({ system: true });
  for (const row of withSystem.rows as ChatRow[]) {
    assert.equal(row.messages[0]?.role, "system");
  }
  assert.equal(withSystem.withoutPrompt, 0);
  const rows = withSystem.rows as ChatRow[];
  assert.equal(rows[0]?.messages[0]?.content, "Prompt of baseline.");
  const changed = buildExport({
    marks: marks(),
    options: {
      format: "pairs",
      holdout: new Set(),
      system: true,
      tools: false,
    },
    reports,
    systemPrompt: (report) =>
      report.setupId === sampleSetupIds.steady ? undefined : "Prompt.",
  });
  assert.equal(changed.withoutPrompt, 1);
  const [rewrite, compare] = changed.rows as PairRow[];
  assert.equal(rewrite?.prompt[0]?.role, "system");
  assert.equal(compare?.prompt[0]?.role, "user");
});

test("a held-out person gives no row, and the rows left out are counted", () => {
  const result = chatRows({ holdout: new Set(["grief"]) });
  assert.equal(result.rows.length, 5);
  assert.equal(result.leftOut, 1);
  const everyone = chatRows({ holdout: new Set(["engaged", "grief"]) });
  assert.equal(everyone.rows.length, 0);
  assert.equal(everyone.leftOut, 6);
  assert.equal(exportJsonl(everyone.rows), "");
  const pairs = chatRows({ format: "pairs", holdout: new Set(["engaged"]) });
  assert.equal(pairs.rows.length, 0);
  assert.equal(pairs.leftOut, 2);
});

test("a mark whose reply or other side is gone is skipped", () => {
  const gone = mark({ setupId: "nothere0000" });
  const noSide = mark({
    against: { setupId: "missing000", sweepId: sampleSweepId },
    better: undefined,
    itemId: wedding,
    setupId: sampleSetupIds.steady,
    turn: 2,
    type: "pair",
  });
  const result = chatRows({}, [gone, noSide, mark()]);
  assert.equal(result.rows.length, 1);
  assert.equal(result.skipped, 2);
});

test("a bad example is never exported", () => {
  const result = chatRows({}, [mark({ type: "bad" })]);
  assert.equal(result.rows.length, 0);
  assert.equal(result.skipped, 0);
  assert.equal(chatRows({ format: "pairs" }, [mark()]).rows.length, 0);
});

test("the export is JSON Lines: one row to a line, and a new line at the end", () => {
  const result = chatRows();
  const text = exportJsonl(result.rows);
  assert.ok(text.endsWith("\n"));
  const lines = text.split("\n").filter(Boolean);
  assert.equal(lines.length, result.rows.length);
  assert.deepEqual(JSON.parse(lines[0] ?? "null"), result.rows[0]);
});

test("the panel's live counts agree with the rows an export holds", () => {
  const read = marks();
  const summaries = read.map((one) => ({
    person: one.person,
    promptOk: one.setupId !== sampleSetupIds.steady,
    type: one.type,
    usable: true,
  }));
  for (const format of ["chat", "pairs"] as const) {
    for (const holdout of [new Set<string>(), new Set(["grief"])]) {
      for (const system of [false, true]) {
        const counts = exportCounts(summaries, { format, holdout, system });
        const result = buildExport({
          marks: read,
          options: { format, holdout, system, tools: false },
          reports,
          systemPrompt: (report) =>
            report.setupId === sampleSetupIds.steady ? undefined : "Prompt.",
        });
        assert.deepEqual(counts, {
          leftOut: result.leftOut,
          rows: result.rows.length,
          withoutPrompt: result.withoutPrompt,
        });
      }
    }
  }
});

test("a mark that cannot be used gives no row in the live counts", () => {
  const counts = exportCounts(
    [
      { person: "a", promptOk: true, type: "good", usable: false },
      { person: "a", promptOk: true, type: "good", usable: true },
      { person: "b", promptOk: true, type: "good", usable: true },
    ],
    { format: "chat", holdout: new Set(["b"]), system: true }
  );
  assert.deepEqual(counts, { leftOut: 1, rows: 1, withoutPrompt: 0 });
});

test("the export's file name carries the day, and its options read from the address", () => {
  assert.equal(
    exportFileName(new Date("2026-12-01T23:59:00.000Z")),
    "sage-lora-2026-12-01.jsonl"
  );
  assert.equal(parseExportFormat("pairs"), "pairs");
  assert.equal(parseExportFormat("other"), "chat");
  assert.equal(parseExportFormat(null), "chat");
  assert.deepEqual(
    [...parseHoldout(" engaged, grief,,")],
    ["engaged", "grief"]
  );
  assert.equal(parseHoldout(undefined).size, 0);
});
