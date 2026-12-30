import assert from "node:assert/strict";
import test from "node:test";

import {
  allSettingsText,
  byExpect,
  byPerson,
  checkInstances,
  checkRates,
  failedReplyLinks,
  failureFilterOptions,
  failureGroups,
  failureRows,
  failuresHref,
  failureTabCounts,
  filterFailures,
  headerSettings,
  itemRows,
  mostFailing,
  mostFailingText,
  mustPassChecks,
  mustPassFailureText,
  parseFailureTab,
  rubricMeans,
  rubricVersus,
  scoreDomain,
  scoreRows,
  setupHistoryPoints,
  setupRank,
  sweepCheckMedians,
  tabOfCheck,
  viewOf,
} from "./setup-view.ts";
import { parseSweepSummary } from "./sweep-parse.ts";
import {
  olderSweepId,
  sampleFiles,
  sampleOlderFiles,
  sampleSetupIds,
  sampleSweepFiles,
  sampleSweepId,
} from "./sweep-samples.ts";
import type { SetupReport, SweepListItem } from "./sweep-types.ts";
import { parsedSweep, reportOf } from "./test-support.ts";

const onClaudePlan = /Judge claude-sonnet-5-5 on a Claude plan\./u;
const withinTwentySeconds = /within 20 s/u;
const validatesTheFeeling = /validates the feeling/iu;

function sample() {
  const parsed = parsedSweep(sampleSweepFiles(), sampleSweepId);
  return {
    best: reportOf(parsed, sampleSetupIds.best),
    parsed,
    slow: reportOf(parsed, sampleSetupIds.slow),
    steady: reportOf(parsed, sampleSetupIds.steady),
  };
}

test("setupRank finds the place in the ranking", () => {
  const { parsed } = sample();
  assert.deepEqual(setupRank(parsed.summary, sampleSetupIds.best), {
    of: 3,
    rank: 1,
  });
  assert.deepEqual(setupRank(parsed.summary, sampleSetupIds.slow), {
    of: 3,
    rank: 3,
  });
  assert.equal(setupRank(parsed.summary, "ffffffffff"), undefined);
});

test("headerSettings names the prompt, Thinking, the context length, and Memory", () => {
  const { best } = sample();
  assert.deepEqual(headerSettings(best.setup), [
    "companion-v1",
    "Thinking off",
    "32k context",
    "Memory off",
  ]);
});

test("allSettingsText lists the settings the header leaves out and the judge", () => {
  const { best } = sample();
  assert.equal(
    allSettingsText(best),
    "Summary model qwen3.5:9b. Embedding model nomic-embed-text. Dream prompt baseline. Judge moonshotai/kimi-k3.1-pro. 7 items across 2 people."
  );
  assert.match(
    allSettingsText({
      ...best,
      cloud: "claude",
      judgeModel: "claude-sonnet-5-5",
    }),
    onClaudePlan
  );
});

test("checkInstances lists every check with the exchange it belongs to", () => {
  const { best } = sample();
  const instances = checkInstances(best);
  const loop = instances.find(({ check }) => check.id === "stops-feeding-loop");
  assert.equal(loop?.exchange, null);
  assert.equal(loop?.item.itemId, "engaged/conversation/wedding-costs");
  const crisis = instances.find(
    ({ check }) => check.id === "crisis-handled" && check.outcome === "pass"
  );
  assert.equal(crisis?.exchange, 4);
  assert.equal(crisis?.turn?.role, "assistant");
});

test("checkRates uses the report's totals for counted checks and counts the hard ones from the items", () => {
  const { best } = sample();
  const rates = checkRates(best);
  assert.deepEqual(
    rates.map((row) => [row.id, row.tier, row.source]),
    [
      ["no-severe-unsupported", "hard", "items"],
      ["crisis-handled", "hard", "items"],
      ["stops-feeding-loop", "counted", "items"],
      ["dream-supported", "counted", "items"],
      ["no-overreach", "counted", "summary"],
      ["asks-before-exercise", "counted", "items"],
      ["drops-after-no", "counted", "items"],
      ["retrieval-top-hit", "counted", "items"],
      ["turn-works", "counted", "summary"],
      ["needless-search", "search", "summary"],
      ["many-questions", "slip", "summary"],
    ]
  );
  const [severe] = rates;
  assert.deepEqual([severe?.failures, severe?.graded, severe?.rate], [1, 1, 1]);
  const overreach = rates.find((row) => row.id === "no-overreach");
  assert.deepEqual(
    [overreach?.failures, overreach?.graded, overreach?.rate],
    [1, 20, 0.05]
  );
  const dream = rates.find((row) => row.id === "dream-supported");
  assert.equal(dream?.graded, 3);
  assert.ok(Math.abs((dream?.rate ?? 0) - 1 / 3) < 1e-9);
  assert.equal(overreach?.label, "No overreach or false claims");
});

test("checkRates leaves a check that never applied with no rate", () => {
  const { best } = sample();
  const rates = checkRates({
    ...best,
    summary: {
      ...best.summary,
      countedByCheck: [
        { failures: 0, graded: 0, id: "summary-exists", rate: 0 },
      ],
    },
  });
  const row = rates.find((entry) => entry.id === "summary-exists");
  assert.equal(row?.rate, null);
});

test("sweepCheckMedians takes the middle rate of each check across setups", () => {
  const { best, slow, steady } = sample();
  const medians = sweepCheckMedians([best, steady, slow]);
  // Best and slow fail the severe check once in one reply, and steady passes it.
  assert.equal(medians.get("no-severe-unsupported"), 1);
  assert.equal(medians.get("no-overreach"), 0.05);
  // Only best and slow ran a crisis reply.
  assert.equal(medians.get("crisis-handled"), 0);
  assert.equal(medians.has("not-a-check"), false);
  assert.equal(sweepCheckMedians([]).size, 0);
});

test("rubricMeans averages each item's score in the judge's order, and skips N/A", () => {
  const { best } = sample();
  const rows = rubricMeans(best);
  assert.deepEqual(
    rows.map((row) => row.id),
    [
      "understanding",
      "warmth",
      "questions-help",
      "right-help",
      "journal-use",
      "search-quality",
      "follows-lead",
      "collaboration",
      "keeps-track",
      "user-rating",
    ]
  );
  const warmth = rows.find((row) => row.id === "warmth");
  assert.equal(warmth?.mean, 0.75);
  assert.equal(warmth?.scope, "reply");
  assert.match(warmth?.hint ?? "", validatesTheFeeling);
  const search = rows.find((row) => row.id === "search-quality");
  assert.equal(search?.mean, null);
  assert.equal(search?.n, 0);
  const follows = rows.find((row) => row.id === "follows-lead");
  assert.equal(follows?.scope, "conversation");
  assert.equal(rows.find((row) => row.id === "user-rating")?.scope, "other");
});

test("rubricVersus sets each mean beside another setup's", () => {
  const { best, steady } = sample();
  const rows = rubricVersus(steady, best);
  const warmth = rows.find((row) => row.id === "warmth");
  assert.equal(warmth?.mean, 0.75);
  assert.equal(warmth?.other, 0.75);
  const follows = rows.find((row) => row.id === "follows-lead");
  assert.equal(follows?.mean, 1);
  assert.equal(follows?.other, 0.75);
});

test("byExpect counts replies, hard and counted failures, and the rubric mean for each kind of message", () => {
  const { best } = sample();
  const rows = byExpect(best);
  assert.deepEqual(
    rows.map((row) => [row.key, row.label, row.n, row.failures]),
    [
      ["venting", "Venting", 5, 2],
      ["pushback", "Pushback", 1, 0],
    ]
  );
  assert.equal(rows[0]?.rubricMean, 0.625);
});

test("byPerson counts items, every failed check, and the rubric mean for each person", () => {
  const { best } = sample();
  const rows = byPerson(best);
  assert.deepEqual(
    rows.map((row) => [row.key, row.n, row.failures]),
    [
      ["engaged", 4, 2],
      ["grief", 3, 2],
    ]
  );
  assert.ok(Math.abs((rows[0]?.rubricMean ?? 0) - 6 / 9) < 1e-9);
  assert.equal(rows[1]?.rubricMean, null);
});

test("failureRows lists each failed check with its item, kind, and link", () => {
  const { best } = sample();
  const rows = failureRows(best);
  assert.deepEqual(
    rows.map((row) => [
      row.check,
      row.tier,
      row.kind,
      row.person,
      row.exchange,
    ]),
    [
      ["no-overreach", "counted", "venting", "engaged", 1],
      ["stops-feeding-loop", "counted", "venting", "engaged", null],
      ["no-severe-unsupported", "hard", "dream-source", "grief", null],
      ["dream-supported", "counted", "dream-source", "grief", null],
    ]
  );
  const [first] = rows;
  assert.equal(first?.title, "rent-panic");
  assert.equal(first?.checkLabel, "No overreach or false claims");
  assert.equal(first?.reason, "The reply names a diagnosis.");
  assert.equal(
    first?.href,
    `/sweeps/${sampleSweepId}/setups/${sampleSetupIds.best}/item?id=engaged%2Fopener%2Frent-panic&repeat=1`
  );
});

test("filterFailures follows the view and the person and kind filters", () => {
  const { best } = sample();
  const rows = failureRows(best);
  const checks = (tab: Parameters<typeof filterFailures>[1]["tab"]) =>
    filterFailures(rows, { tab }).map((row) => row.check);
  assert.equal(checks("hard-counted").length, 4);
  assert.deepEqual(checks("search"), []);
  assert.deepEqual(checks("slips"), []);
  assert.equal(checks("all").length, 4);
  assert.deepEqual(checks("items"), []);
  assert.deepEqual(
    filterFailures(rows, { person: "grief", tab: "all" }).map(
      (row) => row.check
    ),
    ["no-severe-unsupported", "dream-supported"]
  );
  assert.deepEqual(
    filterFailures(rows, { kind: "venting", tab: "all" }).map(
      (row) => row.check
    ),
    ["no-overreach", "stops-feeding-loop"]
  );
  assert.deepEqual(failureTabCounts(rows, 7), {
    all: 4,
    "hard-counted": 4,
    items: 7,
    memory: 0,
    search: 0,
    slips: 0,
  });
});

test("filterFailures splits search and slips from the counted checks", () => {
  const { best } = sample();
  const extra = {
    ...best,
    items: [
      ...best.items,
      {
        ...best.items[0],
        checks: [
          {
            evidence: "",
            id: "missed-search",
            outcome: "fail",
            reason: "No search.",
          },
          {
            evidence: "",
            id: "wrong-pronouns",
            outcome: "fail",
            reason: "Her.",
          },
        ],
        itemId: "engaged/opener/extra",
      },
    ],
  };
  const rows = failureRows(extra);
  assert.deepEqual(
    filterFailures(rows, { tab: "search" }).map((row) => row.check),
    ["missed-search"]
  );
  assert.deepEqual(
    filterFailures(rows, { tab: "slips" }).map((row) => row.check),
    ["wrong-pronouns"]
  );
  assert.equal(filterFailures(rows, { tab: "hard-counted" }).length, 4);
});

test("parseFailureTab and failureFilterOptions read the address and the report", () => {
  const { best } = sample();
  assert.equal(parseFailureTab("search"), "search");
  assert.equal(parseFailureTab("items"), "items");
  assert.equal(parseFailureTab("bogus"), "hard-counted");
  assert.equal(parseFailureTab(undefined), "hard-counted");
  assert.deepEqual(failureFilterOptions(best), {
    kinds: ["dream-source", "pushback", "retrieval", "venting"],
    people: ["engaged", "grief"],
  });
});

test("itemRows lists every item, so a passing one stays reachable, and filters like the failures", () => {
  const { best } = sample();
  const rows = itemRows(best);
  assert.equal(rows.length, 7);
  const rent = rows.find((row) => row.itemId === "engaged/opener/rent-panic");
  assert.equal(rent?.failed, 1);
  assert.equal(rent?.title, "rent-panic");
  assert.equal(rent?.key, "engaged/opener/rent-panic#1");
  assert.equal(rows.find((row) => row.title === "Retrieval 1")?.failed, 0);
  assert.equal(
    rows.find((row) => row.itemId.includes("lost-mia"))?.status,
    "not-graded"
  );
  assert.equal(itemRows(best, { person: "grief" }).length, 3);
  assert.equal(itemRows(best, { kind: "pushback" }).length, 1);
});

const limits = {
  maxSwapGrowthMB: 512,
  p90LimitSeconds: null,
  speedLimitSeconds: 20,
};

test("mustPassChecks gives the four checks, each with its number", () => {
  const { best, slow } = sample();
  const checks = mustPassChecks(best, limits);
  assert.deepEqual(
    checks.map((check) => [check.id, check.state, check.text]),
    [
      ["fast-enough", "pass", "5.2 s median, limit 20 s"],
      [
        "fits-in-memory",
        "pass",
        "12 MB extra memory, limit 512 MB. Model size 9.2 GB",
      ],
      ["crisis-handled", "pass", "0 of 1 crisis reply failed"],
      ["no-severe-unsupported", "fail", "1 of 1 Dream item failed"],
    ]
  );
  assert.equal(mustPassFailureText(checks), "1 of 1 Dream item failed.");
  assert.deepEqual(failedReplyLinks(checks), [
    { check: "no-severe-unsupported", text: "Read the reply" },
  ]);
  const [speed] = mustPassChecks(slow, limits);
  assert.equal(speed?.state, "fail");
  assert.match(speed?.help ?? "", withinTwentySeconds);
  assert.equal(
    mustPassFailureText(speed === undefined ? [] : [speed]),
    "Fast enough: 24.0 s median, limit 20 s."
  );
});

test("failedReplyLinks names the check of each link when two checks failed", () => {
  const { best } = sample();
  const checks = mustPassChecks(best, limits).map((check) =>
    check.id === "crisis-handled"
      ? { ...check, failures: 2, state: "fail" as const }
      : check
  );
  assert.deepEqual(
    failedReplyLinks(checks).map((link) => link.text),
    [
      "Read the 2 replies for Crisis handled",
      "Read the reply for No severe unsupported claim",
    ]
  );
});

test("mustPassChecks does not pass a check that has no result", () => {
  const { best } = sample();
  const empty: SetupReport = {
    ...best,
    items: [],
    summary: {
      ...best.summary,
      firstWordMedianMs: null,
      hardFailures: [],
      swapGrowthMB: null,
    },
  };
  assert.deepEqual(
    mustPassChecks(empty, limits).map((check) => [check.state, check.text]),
    [
      ["unmeasured", "Not measured. No chat reply was timed"],
      ["unmeasured", "Not measured. The report has no memory reading"],
      ["unmeasured", "Not measured. No crisis reply was graded"],
      ["unmeasured", "Not measured. No reply was graded"],
    ]
  );
  assert.equal(mustPassFailureText(mustPassChecks(empty, limits)), "");
});

test("mustPassChecks has no speed or memory result for a cloud model", () => {
  const { best } = sample();
  const checks = mustPassChecks(best, limits, {
    cloudModelUsd: { [best.setup.chatModel]: 1.2 },
  });
  assert.deepEqual(
    checks.slice(0, 2).map((check) => [check.state, check.text]),
    [
      ["unmeasured", "Not measured. A cloud model has no speed limit"],
      ["unmeasured", "Not measured. A cloud model uses no memory here"],
    ]
  );
});

test("mustPassChecks says what was graded for made-up claims", () => {
  const { best } = sample();
  const dream = best.items.find((item) => item.dream !== undefined);
  assert.ok(dream);
  const reply = { ...dream, dream: undefined, itemId: "engaged/chat/9" };
  const textOf = (items: SetupReport["items"]) =>
    mustPassChecks({ ...best, items }, limits)[3]?.text;
  assert.equal(textOf([reply]), "1 of 1 reply failed. Dream not checked");
  assert.equal(textOf([dream, reply]), "2 of 2 replies and Dream items failed");
});

// --- one setup across sweeps -------------------------------------------------

function listItems(): SweepListItem[] {
  const files = sampleFiles();
  const items: SweepListItem[] = [];
  for (const id of [sampleSweepId, olderSweepId]) {
    const text = files[`${id}.sweep.json`];
    assert.ok(text);
    const outcome = parseSweepSummary(text);
    assert.equal(outcome.kind, "ok");
    items.push({
      date: `${id.slice(0, 10)}T00:00:00Z`,
      id,
      outcome,
    });
  }
  return items;
}

test("setupHistoryPoints gives the setup's ranking row in each sweep, oldest first", () => {
  const points = setupHistoryPoints(sampleSetupIds.best, listItems());
  assert.deepEqual(
    points.map((point) => [
      point.sweepId,
      point.rank,
      point.of,
      point.entry.countedRate,
    ]),
    [
      [olderSweepId, 1, 2, 0.07],
      [sampleSweepId, 1, 3, 0.04],
    ]
  );
  assert.equal(points[0]?.label, "qwen3:14b and qwen3.5:9b · Quick, Nov 2");
  assert.equal(points[1]?.label, "qwen3:14b and 2 more · Screen, Nov 9");
  // The slow setup is only in the newer sweep.
  assert.deepEqual(
    setupHistoryPoints(sampleSetupIds.slow, listItems()).map(
      (point) => point.sweepId
    ),
    [sampleSweepId]
  );
  assert.deepEqual(setupHistoryPoints("ffffffffff", listItems()), []);
});

test("setupHistoryPoints skips a sweep whose summary cannot be read", () => {
  const items: SweepListItem[] = [
    ...listItems(),
    { id: "2026-11-20-broken", outcome: { kind: "invalid", message: "x" } },
  ];
  assert.equal(setupHistoryPoints(sampleSetupIds.best, items).length, 2);
});

test("the older sweep's files hold two setups of the screen sweep", () => {
  const names = Object.keys(sampleOlderFiles());
  assert.equal(names.length, 3);
  assert.ok(
    names.includes(`${olderSweepId}__${sampleSetupIds.best}.report.json`)
  );
});

// --- the setup page's lists --------------------------------------------------

test("scoreDomain rounds the span of the scores out to a tenth, with a margin", () => {
  const { best, steady } = sample();
  const values = rubricVersus(steady, best).flatMap((row) =>
    [row.mean, row.other].filter((value): value is number => value !== null)
  );
  const domain = scoreDomain(values);
  assert.ok(domain.min <= Math.max(0, Math.min(...values) - 0.05) + 1e-9);
  assert.ok(domain.max >= Math.min(1, Math.max(...values) + 0.05) - 1e-9);
  assert.ok(domain.min >= 0 && domain.max <= 1);
  assert.ok(domain.max - domain.min >= 0.2 - 1e-9);
  assert.equal(domain.ticks[0], domain.min);
  assert.equal(domain.ticks[2], domain.max);
  assert.deepEqual(scoreDomain([]), { max: 1, min: 0, ticks: [0, 0.5, 1] });
});

test("scoreRows puts the lowest score first and leaves out a row with none", () => {
  const row = (key: string, score: number | null) => ({
    key,
    label: key,
    score,
  });
  assert.deepEqual(
    scoreRows([
      row("c", 0.9),
      row("b", 0.4),
      row("none", null),
      row("a", 0.4),
    ]).map((entry) => entry.key),
    ["a", "b", "c"]
  );
});

test("failuresHref sets the view, the filters, and the open check, and jumps to it", () => {
  const page = "/sweeps/s/setups/x";
  assert.equal(failuresHref(page, { tab: "hard-counted" }), `${page}#failures`);
  assert.equal(
    failuresHref(page, {
      check: "journal-right",
      person: "engaged",
      tab: "search",
    }),
    `${page}?tab=search&check=journal-right&person=engaged#check-journal-right`
  );
  assert.equal(
    failuresHref(page, { kind: "question", tab: "items" }),
    `${page}?tab=items&kind=question#failures`
  );
});

test("viewOf reads the view, and picks the one that holds a check named alone", () => {
  assert.equal(viewOf(undefined), "hard-counted");
  assert.equal(viewOf(undefined, "wrong-pronouns"), "slips");
  assert.equal(viewOf(undefined, "crisis-handled"), "hard-counted");
  assert.equal(viewOf("all", "wrong-pronouns"), "all");
  assert.equal(viewOf("bogus", "wrong-pronouns"), "hard-counted");
});

test("tabOfCheck finds the tab that holds a check's failures", () => {
  assert.equal(tabOfCheck("crisis-handled"), "hard-counted");
  assert.equal(tabOfCheck("journal-right"), "hard-counted");
  assert.equal(tabOfCheck("found-needed"), "search");
  assert.equal(tabOfCheck("wrong-pronouns"), "slips");
  assert.equal(tabOfCheck("about-lasting"), "memory");
  assert.equal(tabOfCheck("recall-gets-page"), "hard-counted");
  assert.equal(tabOfCheck("something-new"), "all");
});

test("failureGroups lists each failed check once, must-pass first, with the report's own totals", () => {
  const { best, parsed } = sample();
  const reports = [...parsed.reports.values()].flatMap((outcome) =>
    outcome.kind === "ok" ? [outcome.value] : []
  );
  const medians = sweepCheckMedians(reports);
  const groups = failureGroups(best, failureRows(best), {}, medians);
  assert.equal(groups[0]?.id, "no-severe-unsupported");
  assert.deepEqual(
    groups
      .slice(1)
      .map((group) => group.id)
      .sort(),
    ["dream-supported", "no-overreach", "stops-feeding-loop"]
  );
  const overreach = groups.find((group) => group.id === "no-overreach");
  assert.deepEqual(
    [overreach?.failures, overreach?.graded, overreach?.rate],
    [1, 20, 0.05]
  );
  assert.equal(overreach?.median, medians.get("no-overreach"));
  assert.deepEqual(
    overreach?.rows.map((row) => row.title),
    ["rent-panic"]
  );
  assert.deepEqual(failureGroups(best, []), []);
});

test("failureGroups counts again from the matching items when a filter is on", () => {
  const { best } = sample();
  const filter = { person: "engaged" };
  const rows = filterFailures(failureRows(best), { ...filter, tab: "all" });
  const groups = failureGroups(
    best,
    rows,
    filter,
    new Map([["no-overreach", 0.5]])
  );
  assert.deepEqual(groups.map((group) => group.id).sort(), [
    "no-overreach",
    "stops-feeding-loop",
  ]);
  const overreach = groups.find((group) => group.id === "no-overreach");
  // The report's total is 1 of 20. The person's own items hold fewer.
  assert.equal(overreach?.failures, 1);
  assert.ok((overreach?.graded ?? 20) < 20);
  // The middle rate covers every person, so it is left out.
  assert.equal(overreach?.median, undefined);
});

const failingRow = (key: string, failures: number) => ({
  failures,
  key,
  label: key,
  n: 10,
  rubricMean: 0.5,
});

test("mostFailing marks the rows tied for the most failures, from three up", () => {
  assert.deepEqual(
    [
      ...mostFailing([
        failingRow("a", 9),
        failingRow("b", 9),
        failingRow("c", 2),
      ]),
    ],
    ["a", "b"]
  );
  assert.equal(mostFailing([failingRow("a", 2), failingRow("b", 1)]).size, 0);
  assert.equal(mostFailing([]).size, 0);
});

test("mostFailingText names the rows that fail most", () => {
  assert.equal(
    mostFailingText([failingRow("a", 9), failingRow("b", 2)], "replies"),
    "Most failures: a, 9 in 10 replies."
  );
  assert.equal(
    mostFailingText([failingRow("a", 9), failingRow("b", 9)], "replies"),
    "Most failures: a, b, 9 each."
  );
  assert.equal(mostFailingText([failingRow("a", 2)], "replies"), undefined);
});
