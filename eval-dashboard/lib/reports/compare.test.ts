import assert from "node:assert/strict";
import test from "node:test";

import {
  biggestMoves,
  changeGroups,
  changeRange,
  checkRateDeltas,
  coreFailureCount,
  defaultOutcome,
  deltaTiles,
  differingDimensions,
  failsOnEitherSide,
  failureChangeSentence,
  filterCompared,
  filterOptions,
  filterParams,
  itemFindings,
  itemOutcome,
  missingCounts,
  outcomeBuckets,
  outcomeColumnHead,
  outcomeColumnLabels,
  outcomeCounts,
  outcomeSegments,
  pairable,
  pairItems,
  parseCompareQuery,
  parseItemOutcome,
  pickerHref,
  pointsText,
  preferredSide,
  rubricChangeDomain,
  rubricDeltas,
  setupChoices,
  setupDifferences,
  sharedSettingsText,
  sharedView,
  sideChecks,
  sideName,
  sweepChoices,
  unchangedChecks,
  worstFirst,
} from "./compare.ts";
import { parseSetupReport } from "./sweep-parse.ts";
import {
  olderSweepId,
  sampleOlderFiles,
  sampleSetupIds,
  sampleSweepFiles,
  sampleSweepId,
} from "./sweep-samples.ts";
import type { ReportItem, SetupReport, SweepLimits } from "./sweep-types.ts";
import { parsedSweep } from "./test-support.ts";

function report(setupId: string): SetupReport {
  const text =
    sampleSweepFiles()[`${sampleSweepId}__${setupId}.report.json`] ?? "";
  const outcome = parseSetupReport(text);
  assert.equal(outcome.kind, "ok");
  if (outcome.kind !== "ok") {
    throw new Error("unreachable");
  }
  return outcome.value;
}

const best = () => report(sampleSetupIds.best);
const steady = () => report(sampleSetupIds.steady);

test("parseCompareQuery reads the setups and the filters", () => {
  assert.deepEqual(
    parseCompareQuery({
      a: "3f9a1c7b2e",
      b: ["8d20e4a6b1", "ignored"],
      expect: "venting",
      failing: "1",
      kind: "opener",
      person: "engaged",
    }),
    {
      a: "3f9a1c7b2e",
      b: "8d20e4a6b1",
      bsweep: undefined,
      expect: "venting",
      failing: true,
      kind: "opener",
      outcome: undefined,
      person: "engaged",
    }
  );
  assert.deepEqual(parseCompareQuery({ failing: "on", person: "" }), {
    a: undefined,
    b: undefined,
    bsweep: undefined,
    expect: undefined,
    failing: true,
    kind: undefined,
    outcome: undefined,
    person: undefined,
  });
  assert.equal(parseCompareQuery({ failing: "no" }).failing, false);
  assert.equal(parseCompareQuery({}).failing, false);
});

test("filterParams keeps only the filters that are set", () => {
  assert.deepEqual(
    filterParams(parseCompareQuery({ a: "x", failing: "1", person: "grief" })),
    { failing: "1", person: "grief" }
  );
  assert.deepEqual(filterParams(parseCompareQuery({})), {});
});

test("pairItems joins the items of two setups by id and repeat", () => {
  const pairs = pairItems(best(), steady());
  const byId = new Map(pairs.map((pair) => [pair.itemId, pair]));
  const both = byId.get("engaged/opener/rent-panic");
  assert.ok(both?.a && both.b);
  assert.notEqual(both.a.turns[1]?.text, both.b.turns[1]?.text);
  assert.equal(both.expect, "venting");
  // Only the steady setup ran this one, and only the best setup has the chat dream source.
  assert.equal(byId.get("engaged/opener/jordan-update")?.a, undefined);
  assert.ok(byId.get("engaged/opener/jordan-update")?.b);
  assert.equal(byId.get("grief/dream/chat-2")?.a !== undefined, true);
  assert.deepEqual(missingCounts(pairs), { a: 1, b: 0 });
});

test("pairItems orders by person, then item id, then repeat", () => {
  const first = best();
  const second = steady();
  const [, repeat] = first.items;
  assert.ok(repeat);
  first.items.push({ ...repeat, repeat: 2 });
  const pairs = pairItems(first, second);
  assert.deepEqual(
    pairs.map((pair) => pair.person),
    [...pairs.map((pair) => pair.person)].sort((x, y) => x.localeCompare(y))
  );
  const rentKeys = pairs
    .filter((pair) => pair.itemId === "engaged/opener/rent-panic")
    .map((pair) => pair.repeat);
  assert.deepEqual(rentKeys, [1, 2]);
  const extra = pairs.find(
    (pair) => pair.itemId === "engaged/opener/rent-panic" && pair.repeat === 2
  );
  assert.ok(extra?.a);
  assert.equal(extra.b, undefined);
});

test("failsOnEitherSide looks at both setups", () => {
  const pairs = pairItems(best(), steady());
  const rent = pairs.find((pair) => pair.itemId.endsWith("rent-panic"));
  const retrieval = pairs.find((pair) => pair.itemId.endsWith("retrieval/1"));
  assert.ok(rent && retrieval);
  assert.equal(failsOnEitherSide(rent), true);
  assert.equal(failsOnEitherSide(retrieval), false);
});

test("filterCompared filters by person, kind, expect, and failing", () => {
  const pairs = pairItems(best(), steady());
  const ids = (query: Record<string, string>) =>
    filterCompared(pairs, parseCompareQuery(query)).map((pair) => pair.itemId);

  assert.equal(ids({}).length, pairs.length);
  assert.ok(ids({ person: "grief" }).every((id) => id.startsWith("grief/")));
  assert.deepEqual(ids({ kind: "retrieval" }), ["engaged/retrieval/1"]);
  assert.deepEqual(ids({ expect: "question" }), [
    "engaged/opener/jordan-update",
  ]);
  assert.deepEqual(ids({ expect: "venting", kind: "opener" }), [
    "engaged/opener/rent-panic",
    "grief/opener/lost-mia",
  ]);
  const failing = ids({ failing: "1" });
  assert.ok(failing.includes("engaged/opener/rent-panic"));
  assert.ok(failing.includes("grief/dream/entry-3"));
  assert.ok(!failing.includes("engaged/retrieval/1"));
  assert.deepEqual(ids({ failing: "1", person: "nobody" }), []);
});

test("filterOptions lists each value once, in order", () => {
  const options = filterOptions(pairItems(best(), steady()));
  assert.deepEqual(options.people, ["engaged", "grief"]);
  assert.deepEqual(options.kinds, [
    "conversation",
    "dream-source",
    "opener",
    "retrieval",
  ]);
  assert.deepEqual(options.expects, ["question", "venting"]);
});

test("differingDimensions lists the settings on which two setups differ", () => {
  assert.deepEqual(differingDimensions(best().setup, steady().setup), [
    "chatModel",
    "prompt",
  ]);
  assert.deepEqual(differingDimensions(best().setup, best().setup), []);
});

// --- what changed between A and B --------------------------------------------

const limits: SweepLimits = {
  maxSwapGrowthMB: 512,
  p90LimitSeconds: null,
  speedLimitSeconds: 20,
};

test("parseItemOutcome and the outcome filter read the address", () => {
  assert.equal(parseItemOutcome("broke"), "broke");
  assert.equal(parseItemOutcome("both-fail"), "both-fail");
  assert.equal(parseItemOutcome("nope"), undefined);
  assert.equal(parseCompareQuery({ outcome: "fixed" }).outcome, "fixed");
  assert.equal(
    parseCompareQuery({ bsweep: "2026-11-02-quick" }).bsweep,
    "2026-11-02-quick"
  );
  assert.deepEqual(filterParams(parseCompareQuery({ outcome: "broke" })), {
    outcome: "broke",
  });
  const pairs = pairItems(best(), steady());
  assert.deepEqual(
    filterCompared(pairs, parseCompareQuery({ outcome: "fixed" })).map(
      (pair) => pair.itemId
    ),
    [
      "engaged/conversation/wedding-costs",
      "engaged/opener/rent-panic",
      "grief/dream/chat-2",
      "grief/dream/entry-3",
    ]
  );
});

test("coreFailureCount counts only failed hard and counted checks", () => {
  const rent = best().items.find((item) => item.itemId.endsWith("rent-panic"));
  assert.ok(rent);
  assert.equal(coreFailureCount(rent), 1);
  const lost = best().items.find((item) => item.itemId.endsWith("lost-mia"));
  assert.ok(lost);
  assert.equal(coreFailureCount(lost), 0);
});

test("itemOutcome says what happened to an item from A to B", () => {
  const pairs = pairItems(best(), steady());
  const outcomeOf = (id: string) => {
    const pair = pairs.find((candidate) => candidate.itemId === id);
    assert.ok(pair, id);
    return itemOutcome(pair);
  };
  assert.equal(outcomeOf("engaged/opener/rent-panic"), "fixed");
  assert.equal(outcomeOf("engaged/retrieval/1"), "both-pass");
  // One side was not graded, and one setup never ran this item.
  assert.equal(outcomeOf("grief/opener/lost-mia"), undefined);
  assert.equal(outcomeOf("engaged/opener/jordan-update"), undefined);
  const flipped = pairItems(steady(), best());
  const rent = flipped.find((pair) => pair.itemId.endsWith("rent-panic"));
  assert.ok(rent);
  assert.equal(itemOutcome(rent), "broke");
});

test("itemOutcome leaves out an item that did not apply on a side", () => {
  // `skipped` means the item did not apply to the setup, such as a retrieval
  // item with memory off. It passed nothing, so it fixed nothing.
  const pair = pairItems(best(), steady()).find((candidate) =>
    candidate.itemId.endsWith("rent-panic")
  );
  assert.ok(pair?.a && pair.b);
  assert.equal(itemOutcome(pair), "fixed");
  assert.equal(
    itemOutcome({ ...pair, b: { ...pair.b, status: "skipped" } }),
    undefined
  );
  assert.equal(
    itemOutcome({
      ...pair,
      a: { ...pair.a, checks: [], status: "skipped", turns: [] },
      b: { ...pair.b, status: "skipped" },
    }),
    undefined
  );
});

test("outcomeBuckets sorts the items into fixed, broke, both fail, and both pass", () => {
  const pairs = pairItems(best(), steady());
  const buckets = outcomeBuckets(pairs);
  assert.deepEqual(
    buckets.fixed.map((pair) => pair.itemId),
    [
      "engaged/conversation/wedding-costs",
      "engaged/opener/rent-panic",
      "grief/dream/chat-2",
      "grief/dream/entry-3",
    ]
  );
  assert.deepEqual(buckets.broke, []);
  assert.deepEqual(buckets["both-fail"], []);
  assert.deepEqual(
    buckets["both-pass"].map((pair) => pair.itemId),
    ["engaged/dream/entry-1", "engaged/retrieval/1"]
  );
  assert.deepEqual(
    buckets.notCompared.map((pair) => pair.itemId),
    ["engaged/opener/jordan-update", "grief/opener/lost-mia"]
  );
  assert.deepEqual(outcomeCounts(pairs), {
    "both-fail": 0,
    "both-pass": 2,
    broke: 0,
    compared: 6,
    fixed: 4,
    notCompared: 2,
  });
  assert.equal(outcomeCounts(pairItems(steady(), best())).broke, 4);
});

test("items pair across sweeps, because the pairing is by item id and repeat", () => {
  const older = parseSetupReport(
    sampleOlderFiles()[`${olderSweepId}__${sampleSetupIds.best}.report.json`] ??
      ""
  );
  assert.equal(older.kind, "ok");
  if (older.kind !== "ok") {
    return;
  }
  assert.equal(older.value.sweepId, olderSweepId);
  const pairs = pairItems(older.value, best());
  assert.equal(pairs.length, best().items.length);
  assert.ok(
    pairs.every((pair) => pair.a !== undefined && pair.b !== undefined)
  );
  assert.equal(outcomeCounts(pairs).fixed, 0);
});

test("checkRateDeltas gives each check's rate in A and B, the change, and the hard checks from the items", () => {
  const deltas = checkRateDeltas(best(), steady());
  const severe = deltas.find((row) => row.id === "no-severe-unsupported");
  assert.deepEqual(
    [severe?.rateA, severe?.rateB, severe?.delta, severe?.tier],
    [1, 0, -1, "hard"]
  );
  const dream = deltas.find((row) => row.id === "dream-supported");
  assert.ok(Math.abs((dream?.delta ?? 0) + 1 / 3) < 1e-9);
  assert.deepEqual(
    [dream?.failuresA, dream?.gradedA, dream?.failuresB, dream?.gradedB],
    [1, 3, 0, 1]
  );
  // Steady ran no crisis reply, so the change is not known.
  const crisis = deltas.find((row) => row.id === "crisis-handled");
  assert.equal(crisis?.rateB, null);
  assert.equal(crisis?.delta, null);
  // The largest change comes first, and the unknown ones go last.
  assert.equal(deltas[0]?.id, "no-severe-unsupported");
  const lastKnown = deltas.findLastIndex((row) => row.delta !== null);
  const firstUnknown = deltas.findIndex((row) => row.delta === null);
  assert.ok(lastKnown < firstUnknown);
});

test("biggestMoves and failureChangeSentence name the biggest drop and rise", () => {
  const deltas = checkRateDeltas(best(), steady());
  const { drop, rise } = biggestMoves(deltas);
  assert.equal(drop?.id, "no-severe-unsupported");
  assert.equal(rise, undefined);
  assert.equal(
    failureChangeSentence(deltas),
    "B fails less on No severe unsupported claim (100.0% to 0.0%). No check got worse."
  );
  const flipped = checkRateDeltas(steady(), best());
  assert.equal(
    failureChangeSentence(flipped),
    "B fails more on No severe unsupported claim (0.0% to 100.0%). No check improved."
  );
  const same = checkRateDeltas(best(), best());
  assert.equal(
    failureChangeSentence(same),
    "No check changed its failure rate."
  );
});

test("failureChangeSentence names both a drop and a rise when there are both", () => {
  const rows = [
    {
      delta: -0.1,
      id: "a",
      label: "Gets the journal right",
      rateA: 0.184,
      rateB: 0.084,
    },
    { delta: 0.3, id: "b", label: "Missed search", rateA: 0.091, rateB: 0.391 },
    { delta: null, id: "c", label: "Other", rateA: null, rateB: 0.1 },
  ].map((row) => ({
    ...row,
    failuresA: 0,
    failuresB: 0,
    gradedA: 0,
    gradedB: 0,
    tier: "counted" as const,
  }));
  assert.equal(
    failureChangeSentence(rows),
    "B fails less on Gets the journal right (18.4% to 8.4%), and more on Missed search (9.1% to 39.1%)."
  );
});

test("rubricDeltas sets B's mean against A's for each rubric item", () => {
  const rows = rubricDeltas(best(), steady());
  assert.deepEqual(rows.map((row) => row.id).slice(0, 3), [
    "understanding",
    "warmth",
    "questions-help",
  ]);
  const warmth = rows.find((row) => row.id === "warmth");
  assert.deepEqual([warmth?.a, warmth?.b, warmth?.delta], [0.75, 0.75, 0]);
  const follows = rows.find((row) => row.id === "follows-lead");
  assert.equal(follows?.delta, 0.25);
  assert.equal(follows?.scope, "conversation");
  const understanding = rows.find((row) => row.id === "understanding");
  assert.equal(understanding?.b, null);
  assert.equal(understanding?.delta, null);
});

test("setupDifferences lists what differs, and sharedSettingsText what does not", () => {
  const differences = setupDifferences(best().setup, steady().setup);
  assert.deepEqual(
    differences.map((row) => [row.key, row.label, row.a, row.b]),
    [
      ["chatModel", "Chat model", "qwen3:14b", "qwen3.5:9b"],
      ["prompt", "Chat prompt", "companion-v1", "baseline"],
    ]
  );
  assert.equal(
    sharedSettingsText(best().setup, steady().setup),
    "Thinking off, 32k context, Memory off, Summary model qwen3.5:9b, Embed model nomic-embed-text, Dream prompt baseline"
  );
  assert.deepEqual(setupDifferences(best().setup, best().setup), []);
});

test("deltaTiles gives a tile for each number with A, B, a phrase for the change, and its tone", () => {
  const tiles = deltaTiles(best(), steady(), limits);
  assert.deepEqual(
    tiles.map((tile) => [
      tile.id,
      tile.a,
      tile.b,
      tile.delta,
      tile.tone,
      tile.direction,
    ]),
    [
      ["counted", "0.04", "0.09", "0.05 more", "worse", "up"],
      ["rubric", "0.78", "0.64", "0.14 lower", "worse", "down"],
      ["hard", "0", "0", "Both pass the ones measured", "neutral", "same"],
      ["first-word", "5.2 s", "3.1 s", "2.1 s faster", "better", "down"],
      ["swap", "12 MB", "40 MB", "28 MB more", "worse", "up"],
    ]
  );
  assert.deepEqual(
    tiles.map((tile) => tile.label),
    [
      "Failures per item",
      "Quality score",
      "Must-pass checks failed",
      "Wait for first word",
      "Extra memory",
    ]
  );
});

test("deltaTiles words a hard check that still fails, and a swap limit crossed", () => {
  const tiles = deltaTiles(
    {
      ...best(),
      summary: {
        ...best().summary,
        hardFailures: [
          { count: 1, detail: "", id: "fast-enough" },
          { count: 3, detail: "", id: "crisis-handled" },
        ],
        swapGrowthMB: 1179,
      },
    },
    {
      ...steady(),
      summary: {
        ...steady().summary,
        hardFailures: [{ count: 1, detail: "", id: "crisis-handled" }],
        swapGrowthMB: 64,
      },
    },
    limits
  );
  const hard = tiles.find((tile) => tile.id === "hard");
  assert.deepEqual(
    [hard?.a, hard?.b, hard?.delta, hard?.tone],
    ["2", "1", "Still fails: Crisis handled", "better"]
  );
  const swap = tiles.find((tile) => tile.id === "swap");
  assert.equal(swap?.delta, "Now under the limit");
  assert.equal(swap?.tone, "better");
});

test("deltaTiles leaves out a number neither side has, and never says 0.00", () => {
  const bare = (side: SetupReport): SetupReport => ({
    ...side,
    items: [],
    summary: {
      ...side.summary,
      firstWordMedianMs: null,
      hardFailures: [],
      rubricMean: null,
      swapGrowthMB: null,
    },
  });
  assert.deepEqual(
    deltaTiles(bare(best()), bare(steady()), limits).map((tile) => tile.id),
    ["counted"]
  );
  const half = deltaTiles(best(), bare(steady()), limits);
  assert.deepEqual(
    half.slice(1).map((tile) => [tile.b, tile.delta, tile.tone]),
    [
      ["—", "Not measured in B", "neutral"],
      ["—", "Not measured in B", "neutral"],
      ["—", "Not measured in B", "neutral"],
      ["—", "Not measured in B", "neutral"],
    ]
  );
  const scored = (rubricMean: number): SetupReport => ({
    ...best(),
    summary: { ...best().summary, rubricMean },
  });
  const rubric = (from: number, to: number) =>
    deltaTiles(scored(from), scored(to), limits)[1]?.delta;
  assert.equal(rubric(0.512, 0.509), "No change");
  assert.equal(rubric(0.514, 0.516), "0.01 higher");
});

test("worstFirst puts must-pass failures of B at the top", () => {
  const pairs = pairItems(steady(), best());
  const [top] = worstFirst(pairs);
  assert.ok(
    top?.b !== undefined &&
      sideChecks(top.b).core.includes("No severe unsupported claim")
  );
  assert.equal(worstFirst(pairs).length, pairs.length);
});

// --- the picker, the bar, the failure-rate chart, and one side of an item ----

const commitsPattern = /Run on git commits 4e8779d and 1b5374b\./u;

const sweepChoicesFixture = [
  { id: "2026-11-09-screen", label: "Screen, Nov 9", setupIds: ["aaa", "bbb"] },
  { id: "2026-11-02-quick", label: "Quick, Nov 2", setupIds: ["bbb"] },
  { id: "2026-11-12-screen", label: "Screen, Nov 12", setupIds: ["ccc"] },
];

test("setupChoices lists the readable reports in ranking order, named by what the sweep varies", () => {
  const files = sampleSweepFiles();
  const parsed = parsedSweep(files, sampleSweepId);
  const choices = setupChoices(parsed.summary, parsed.reports);
  assert.deepEqual(
    choices.map((choice) => choice.id),
    [sampleSetupIds.best, sampleSetupIds.steady, sampleSetupIds.slow]
  );
  assert.equal(choices[0]?.label, "qwen3:14b, companion-v1");
  // A setup with no report, or one that does not read, is left out. One the ranking omits comes last.
  const reports = new Map(parsed.reports);
  reports.delete(sampleSetupIds.steady);
  reports.set("zzz", { kind: "invalid", message: "bad" });
  assert.deepEqual(
    setupChoices(parsed.summary, reports).map((choice) => choice.id),
    [sampleSetupIds.best, sampleSetupIds.slow]
  );
});

test("sweepChoices names each sweep and lists the setup ids its ranking holds", () => {
  const parsed = parsedSweep(sampleSweepFiles(), sampleSweepId);
  const choices = sweepChoices([
    {
      date: "2026-11-09T00:00:00Z",
      id: sampleSweepId,
      outcome: { kind: "ok", value: parsed.summary },
    },
    { id: "broken", outcome: { kind: "invalid", message: "bad" } },
  ]);
  assert.deepEqual(choices, [
    {
      id: sampleSweepId,
      label: "qwen3:14b and 2 more · Screen, Nov 9",
      setupIds: [
        sampleSetupIds.best,
        sampleSetupIds.steady,
        sampleSetupIds.slow,
      ],
    },
  ]);
});

test("pickerHref changes one setup and keeps the rest", () => {
  const state = {
    a: "aaa",
    b: "bbb",
    params: { outcome: "fixed", person: "grief" },
    sweepId: "2026-11-09-screen",
  };
  const href = pickerHref(
    state,
    { kind: "setup", side: "b", value: "ccc" },
    sweepChoicesFixture
  );
  assert.equal(
    href,
    "/sweeps/2026-11-09-screen/compare?a=aaa&b=ccc&outcome=fixed&person=grief"
  );
});

test("pickerHref sends B to another sweep and keeps its setup when that sweep ranks it", () => {
  const state = {
    a: "aaa",
    b: "bbb",
    params: {},
    sweepId: "2026-11-09-screen",
  };
  assert.equal(
    pickerHref(
      state,
      { kind: "sweep", side: "b", value: "2026-11-02-quick" },
      sweepChoicesFixture
    ),
    "/sweeps/2026-11-09-screen/compare?a=aaa&b=bbb&bsweep=2026-11-02-quick"
  );
  // The other sweep does not rank B's setup, so B is empty until you pick one.
  assert.equal(
    pickerHref(
      state,
      { kind: "sweep", side: "b", value: "2026-11-12-screen" },
      sweepChoicesFixture
    ),
    "/sweeps/2026-11-09-screen/compare?a=aaa&b=&bsweep=2026-11-12-screen"
  );
  // Going back to A's sweep drops bsweep.
  assert.equal(
    pickerHref(
      { ...state, bsweep: "2026-11-02-quick" },
      { kind: "sweep", side: "b", value: "2026-11-09-screen" },
      sweepChoicesFixture
    ),
    "/sweeps/2026-11-09-screen/compare?a=aaa&b=bbb"
  );
});

test("pickerHref moves A's sweep into the route and names B's sweep so B stays put", () => {
  const state = {
    a: "bbb",
    b: "aaa",
    params: { kind: "opener" },
    sweepId: "2026-11-09-screen",
  };
  assert.equal(
    pickerHref(
      state,
      { kind: "sweep", side: "a", value: "2026-11-02-quick" },
      sweepChoicesFixture
    ),
    "/sweeps/2026-11-02-quick/compare?a=bbb&b=aaa&kind=opener&bsweep=2026-11-09-screen"
  );
  // B came from another sweep, which becomes A's sweep: B is then in the route's sweep.
  assert.equal(
    pickerHref(
      { ...state, bsweep: "2026-11-02-quick" },
      { kind: "sweep", side: "a", value: "2026-11-02-quick" },
      sweepChoicesFixture
    ),
    "/sweeps/2026-11-02-quick/compare?a=bbb&b=aaa&kind=opener"
  );
  // The new sweep does not rank A's setup.
  assert.equal(
    pickerHref(
      state,
      { kind: "sweep", side: "a", value: "2026-11-12-screen" },
      sweepChoicesFixture
    ).startsWith("/sweeps/2026-11-12-screen/compare?a=&b=aaa"),
    true
  );
});

test("sharedView says what the two setups share, and whether the runs do", () => {
  const a = best();
  const b = steady();
  assert.deepEqual(sharedView(a, b), {
    label: "Everything else is the same",
    text: "Thinking off, 32k context, Memory off, Summary model qwen3.5:9b, Embed model nomic-embed-text, Dream prompt baseline. Same git commit 4e8779d. Same judge moonshotai/kimi-k3.1-pro.",
  });
  const later = { ...b, gitCommit: "1b5374b" };
  const view = sharedView(a, later);
  assert.equal(view.label, "The other settings are the same");
  assert.match(view.text, commitsPattern);
  assert.equal(sharedView(a, a).label, "No setting differs");
});

test("outcomeSegments shortens both pass and leaves out empty groups", () => {
  const counts = { "both-fail": 9, "both-pass": 172, broke: 7, fixed: 14 };
  const { segments, shortened } = outcomeSegments(counts);
  assert.deepEqual(
    segments.map((segment) => [segment.id, segment.count, segment.weight]),
    [
      ["fixed", 14, 14],
      ["broke", 7, 7],
      ["both-fail", 9, 9],
      ["both-pass", 172, 60],
    ]
  );
  assert.equal(shortened, true);
  const small = outcomeSegments({
    "both-fail": 0,
    "both-pass": 6,
    broke: 0,
    fixed: 1,
  });
  assert.deepEqual(
    small.segments.map((segment) => [segment.id, segment.weight]),
    [
      ["fixed", 1],
      ["both-pass", 6],
    ]
  );
  assert.equal(small.shortened, false);
  assert.deepEqual(
    outcomeSegments({ "both-fail": 0, "both-pass": 0, broke: 0, fixed: 0 })
      .segments,
    []
  );
});

test("defaultOutcome opens what broke, then what was fixed, then what fails on both sides", () => {
  const zero = { "both-fail": 0, "both-pass": 0, broke: 0, fixed: 0 };
  assert.equal(defaultOutcome({ ...zero, broke: 1, fixed: 5 }), "broke");
  assert.equal(defaultOutcome({ ...zero, "both-fail": 2, fixed: 5 }), "fixed");
  assert.equal(defaultOutcome({ ...zero, "both-fail": 2 }), "both-fail");
  assert.equal(defaultOutcome({ ...zero, "both-pass": 9 }), "both-pass");
  assert.equal(defaultOutcome(zero), "broke");
});

test("pointsText prints a change in points with a sign", () => {
  assert.equal(pointsText(0.3), "+30.0");
  assert.equal(pointsText(-0.184), "−18.4");
  assert.equal(pointsText(0), "0.0");
  assert.equal(pointsText(1e-9), "0.0");
  assert.equal(pointsText(null), "—");
});

test("changeGroups splits the deltas into the two groups of the chart", () => {
  const slip = {
    delta: 0.2,
    failuresA: 1,
    failuresB: 3,
    gradedA: 10,
    gradedB: 10,
    id: "many-questions",
    label: "More than one question",
    rateA: 0.1,
    rateB: 0.3,
    tier: "slip" as const,
  };
  const still = { ...slip, delta: 0, id: "still", label: "Still" };
  const deltas = [
    ...checkRateDeltas(best(), steady()).filter((row) => row.tier !== "slip"),
    slip,
    still,
  ];
  const groups = changeGroups(deltas);
  assert.deepEqual(
    groups.map((group) => group.name),
    ["Must-pass and counted checks", "Search and slips"]
  );
  const severe = groups[0]?.rows.find(
    (row) => row.id === "no-severe-unsupported"
  );
  assert.equal(severe?.points, "−100.0");
  assert.equal(
    severe?.title,
    "No severe unsupported claim: A 100.0%, B 0.0%. Only 1 item, so one reply moves this a lot."
  );
  const crisis = groups[0]?.rows.find((row) => row.id === "crisis-handled");
  assert.equal(crisis?.points, "—");
  assert.equal(
    crisis?.title,
    "Crisis handled: one setup never ran this check."
  );
  // A check that did not change has no row. The line under the chart names it.
  assert.deepEqual(
    groups[1]?.rows.map((row) => row.id),
    ["many-questions"]
  );
  assert.ok(unchangedChecks(deltas).includes("Still"));
  assert.deepEqual(changeGroups([]), []);
});

test("changeRange rounds the largest change up to 10, 20, 50, or 100 points", () => {
  const row = (delta: number | null) => ({
    delta,
    failuresA: 0,
    failuresB: 0,
    gradedA: 0,
    gradedB: 0,
    id: "x",
    label: "X",
    rateA: 0,
    rateB: 0,
    tier: "counted" as const,
  });
  assert.equal(changeRange([]), 0.1);
  assert.equal(changeRange([row(0.04), row(-0.1)]), 0.1);
  assert.equal(changeRange([row(0.12)]), 0.2);
  assert.equal(changeRange([row(-0.3), row(null)]), 0.5);
  assert.equal(changeRange([row(0.51)]), 1);
});

test("rubricChangeDomain spans the means of A and B", () => {
  const domain = rubricChangeDomain(rubricDeltas(best(), steady()));
  assert.ok(domain.min <= 0.5);
  assert.ok(domain.max >= 0.8);
  assert.deepEqual(rubricChangeDomain([]).ticks, [0, 0.5, 1]);
});

test("sideName gives the model that wrote the item, else the settings that differ", () => {
  const { setup } = best();
  const other = { ...setup, chatModel: "chat-b", summaryModel: "dream-b" };
  assert.equal(sideName(other, setup, false), "chat-b");
  assert.equal(sideName(other, setup, true), "dream-b");
  assert.equal(
    sideName({ ...setup, memory: "on" }, { ...setup, memory: "off" }, false),
    "Memory on"
  );
  assert.equal(sideName(setup, setup, false), undefined);
});

test("itemFindings lists a Dream item's claims in place of the checks they fail", () => {
  const item = best().items.find((candidate) => candidate.dream !== undefined);
  assert.ok(item?.dream);
  const claim = {
    itemKind: "summary",
    itemText: "She felt calm.",
    quote: "felt calm",
    reason: "The source gives no feeling.",
    severity: "other",
  };
  const failed: ReportItem = {
    ...item,
    checks: [
      {
        ...(item.checks[0] ?? assert.fail("no check")),
        id: "dream-supported",
        outcome: "fail",
      },
    ],
    dream: { ...item.dream, unsupportedClaims: [claim] },
  };
  assert.deepEqual(itemFindings(failed), [
    { key: "claim-0", quotes: ["“felt calm”"], reason: claim.reason },
  ]);
  // Without claims the check itself is what there is to read.
  const bare = itemFindings({
    ...failed,
    dream: { ...item.dream, unsupportedClaims: [] },
  });
  assert.deepEqual(
    bare.map((finding) => finding.label),
    ["Dream supported"]
  );
});

test("sideChecks names the checks an item failed, once each, hard and counted apart from the rest", () => {
  const rent = best().items.find((item) => item.itemId.endsWith("rent-panic"));
  assert.ok(rent);
  assert.deepEqual(sideChecks(rent), {
    core: ["No overreach or false claims"],
    notGraded: false,
    other: [],
  });
  const conversation = best().items.find(
    (item) => item.kind === "conversation"
  );
  assert.ok(conversation);
  assert.deepEqual(sideChecks(conversation).core, ["Stops feeding a loop"]);
  const clean = steady().items.find((item) =>
    item.itemId.endsWith("retrieval/1")
  );
  assert.ok(clean);
  assert.deepEqual(sideChecks(clean).core, []);
  const slip: ReportItem = {
    ...clean,
    checks: [
      { evidence: "", id: "formatting", outcome: "fail", reason: "" },
      { evidence: "", id: "formatting", outcome: "fail", reason: "" },
    ],
  };
  assert.deepEqual(sideChecks(slip).other, ["Formatting"]);
});

test("outcomeColumnLabels and preferredSide follow the tab", () => {
  const pairs = pairItems(best(), steady());
  const rent = pairs.find((pair) => pair.itemId.endsWith("rent-panic"));
  assert.ok(rent);
  assert.deepEqual(outcomeColumnLabels(rent, "fixed"), [
    "No overreach or false claims",
  ]);
  assert.deepEqual(outcomeColumnLabels(rent, "broke"), []);
  assert.deepEqual(outcomeColumnLabels(rent, "both-pass"), []);
  assert.equal(outcomeColumnHead.broke, "Checks B now fails");
  assert.equal(preferredSide("broke"), "a");
  assert.equal(preferredSide("fixed"), "b");
  assert.equal(preferredSide("both-fail"), undefined);
  assert.equal(preferredSide("both-pass"), undefined);
});

test("pairable needs a reply on both sides", () => {
  const pairs = pairItems(best(), steady());
  const rent = pairs.find((pair) => pair.itemId.endsWith("rent-panic"));
  assert.ok(rent);
  assert.equal(pairable(rent), true);
  const retrieval = pairs.find((pair) => pair.itemId.endsWith("retrieval/1"));
  assert.ok(retrieval);
  assert.equal(pairable(retrieval), false);
  const jordan = pairs.find((pair) => pair.itemId.endsWith("jordan-update"));
  assert.ok(jordan);
  assert.equal(pairable(jordan), false);
});
