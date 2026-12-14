import assert from "node:assert/strict";
import test from "node:test";

import { checkHint, checkLabel, checkTier, tierLabel } from "./check-info.ts";
import { parseSetupReport, parseSweepSummary } from "./sweep-parse.ts";
import {
  sampleFiles,
  sampleSetupIds,
  sampleSweepFiles,
  sampleSweepId,
  wideSweepId,
} from "./sweep-samples.ts";
import type {
  ParseOutcome,
  RankingEntry,
  SetupReport,
  SweepListItem,
} from "./sweep-types.ts";
import {
  cloudModelsCostTip,
  colorAxisOf,
  compareSweepsNewestFirst,
  costLabel,
  costNoun,
  costTip,
  decodeParam,
  dimensionValueLabel,
  effectValueText,
  failedCheckCount,
  hardCheckPassCounts,
  hardCheckStates,
  heatLevel,
  heatMap,
  parseEffectMetric,
  type RankingRow,
  rankingRows,
  recentSweeps,
  scatterChart,
  settingEffects,
  setupHref,
  setupLabel,
  setupName,
  sharedSettings,
  sweepDateIso,
  sweepHref,
  sweepIdName,
  sweepLabels,
  sweepName,
  sweepStartedAt,
  varyingDimensions,
  whyFirst,
} from "./sweep-view.ts";
import { parsedSweep } from "./test-support.ts";

const withinTwentySeconds = /within 20 s/u;
const swapLimit = /512 MB/u;
const apiPrices = /API prices/u;
const usageCredits = /usage credits/u;
const aiGateway = /AI Gateway/u;

const setup = {
  about: "none",
  chatModel: "qwen3:14b",
  contextLength: 32_768,
  dreamPrompt: "baseline",
  embedModel: "nomic-embed-text",
  memory: "off",
  prompt: "companion-v1",
  summaryModel: "qwen3.5:9b",
  thinking: "off",
};

test("varyingDimensions lists the axes with more than one value", () => {
  assert.deepEqual(
    varyingDimensions({
      chatModel: ["a", "b"],
      memory: ["off"],
      prompt: ["baseline", "companion-v1"],
      thinking: ["off", "on"],
    }),
    ["chatModel", "prompt", "thinking"]
  );
});

test("varyingDimensions falls back to the chat model and prompt", () => {
  assert.deepEqual(varyingDimensions({ chatModel: ["a"] }), [
    "chatModel",
    "prompt",
  ]);
  assert.deepEqual(varyingDimensions({}), ["chatModel", "prompt"]);
});

test("setupLabel names only the dimensions it is given", () => {
  assert.equal(setupLabel(setup), "qwen3:14b · companion-v1");
  assert.equal(
    setupLabel(setup, ["chatModel", "thinking", "memory", "contextLength"]),
    "qwen3:14b · thinking off · memory off · context 32768"
  );
});

test("sweepDateIso reads the date at the start of the sweep id", () => {
  assert.equal(sweepDateIso("2026-11-09-screen"), "2026-11-09T00:00:00Z");
  assert.equal(
    sweepDateIso("2026-11-09T0612-screen", "2026-11-10T01:00:00.000Z"),
    "2026-11-09T00:00:00Z"
  );
});

test("sweepDateIso uses the file time when the id has no date", () => {
  assert.equal(
    sweepDateIso("nightly", "2026-11-10T01:00:00.000Z"),
    "2026-11-10T01:00:00.000Z"
  );
  assert.equal(
    sweepDateIso("2026-13-45-screen", "2026-11-10T01:00:00.000Z"),
    "2026-11-10T01:00:00.000Z"
  );
  assert.equal(sweepDateIso("nightly"), undefined);
  assert.equal(sweepDateIso("nightly", "not a date"), undefined);
});

test("compareSweepsNewestFirst puts dated sweeps first, newest on top", () => {
  const sorted = [
    { id: "b" },
    { date: "2026-11-08T00:00:00Z", id: "old" },
    { date: "2026-11-09T00:00:00Z", id: "a-new" },
    { date: "2026-11-09T00:00:00Z", id: "b-new" },
    { id: "a" },
  ].sort(compareSweepsNewestFirst);
  assert.deepEqual(
    sorted.map((item) => item.id),
    ["b-new", "a-new", "old", "b", "a"]
  );
});

function parsedSample(): {
  reports: Map<string, ParseOutcome<SetupReport>>;
  summary: ReturnType<typeof parseSweepSummary>;
} {
  const reports = new Map<string, ParseOutcome<SetupReport>>();
  let summary: ReturnType<typeof parseSweepSummary> | undefined;
  for (const [name, text] of Object.entries(sampleSweepFiles())) {
    if (name.endsWith(".sweep.json")) {
      summary = parseSweepSummary(text);
      continue;
    }
    const outcome = parseSetupReport(text);
    if (outcome.kind === "ok") {
      reports.set(outcome.value.setupId, outcome);
    }
  }
  if (summary === undefined) {
    throw new Error("The samples have no sweep summary.");
  }
  return { reports, summary };
}

test("rankingRows keeps the runner's order and names each setup", () => {
  const { reports, summary } = parsedSample();
  assert.equal(summary.kind, "ok");
  if (summary.kind !== "ok") {
    return;
  }
  const rows = rankingRows(summary.value, reports);
  assert.deepEqual(
    rows.map((row) => [row.rank, row.entry.setupId, row.label, row.state]),
    [
      [1, sampleSetupIds.best, "qwen3:14b · companion-v1", "ok"],
      [2, sampleSetupIds.steady, "qwen3.5:9b · baseline", "ok"],
      [3, sampleSetupIds.slow, "gpt-oss:20b · companion-v1", "ok"],
    ]
  );
  assert.equal(rows[0]?.p90Ms, 9100);
  assert.equal(rows[2]?.p90Ms, 41_000);
});

test("rankingRows falls back to the setup id when a report is missing", () => {
  const { reports, summary } = parsedSample();
  assert.equal(summary.kind, "ok");
  if (summary.kind !== "ok") {
    return;
  }
  reports.delete(sampleSetupIds.steady);
  reports.set(sampleSetupIds.slow, {
    kind: "unsupported",
    message: "This report has schema version 2.",
  });
  const rows = rankingRows(summary.value, reports);
  assert.equal(rows[1]?.label, sampleSetupIds.steady);
  assert.equal(rows[1]?.state, "missing");
  assert.equal(rows[1]?.p90Ms, null);
  assert.equal(rows[2]?.label, sampleSetupIds.slow);
  assert.equal(rows[2]?.state, "unsupported");
  assert.equal(rows[0]?.state, "ok");
});

test("rankingRows counts the items the judge did not grade", () => {
  const { reports, summary } = parsedSample();
  assert.equal(summary.kind, "ok");
  if (summary.kind !== "ok") {
    return;
  }
  reports.delete(sampleSetupIds.steady);
  const rows = rankingRows(summary.value, reports);
  assert.deepEqual(
    rows.map((row) => row.notGraded),
    [0, null, 2]
  );
});

test("the cost is named as the API would bill it on the Claude plan", () => {
  assert.equal(costLabel("claude"), "Cost at API prices");
  assert.equal(costNoun("claude"), "cost at API prices");
  assert.match(costTip("claude"), apiPrices);
  assert.match(costTip("claude"), usageCredits);
  assert.equal(costLabel("gateway"), "Cost");
  assert.equal(costNoun("gateway"), "cost");
  assert.match(costTip("gateway"), aiGateway);
});

test("the cost tip names what each cloud model cost, and says nothing without one", () => {
  assert.equal(cloudModelsCostTip({}), "");
  assert.equal(
    cloudModelsCostTip({ "claude-haiku-5-5": 0.314 }),
    "It also counts $0.31 for claude-haiku-5-5 in Chat and Dream."
  );
});

test("setupName gives the chat model and the other settings that vary", () => {
  assert.equal(
    setupName(setup, {
      chatModel: ["a", "b"],
      prompt: ["x", "y"],
      thinking: ["on", "off"],
    }),
    "qwen3:14b, companion-v1, Thinking off"
  );
  // With nothing varying, the prompt still tells setups apart.
  assert.equal(setupName(setup, {}), "qwen3:14b, companion-v1");
});

test("sharedSettings names the settings the sweep file gives one value", () => {
  assert.deepEqual(
    sharedSettings({
      axes: {
        contextLength: [32_768],
        dreamPrompt: ["baseline"],
        embedModel: ["nomic-embed-text"],
        memory: ["off"],
        prompt: ["baseline", "companion-v1"],
        summaryModel: ["qwen3.5:9b"],
      },
      repeats: 1,
    }),
    {
      long: "Summary model qwen3.5:9b. Embedding model nomic-embed-text. Dream prompt baseline. Context length 32,768 tokens. Memory off. One repeat per question.",
      short: "32k context, memory off, Dream prompt baseline",
    }
  );
  assert.deepEqual(sharedSettings({ axes: { memory: ["off"] }, repeats: 3 }), {
    long: "Memory off. 3 repeats per question.",
    short: "memory off",
  });
  assert.equal(
    sharedSettings({ axes: { prompt: ["a", "b"] }, repeats: 1 }),
    undefined
  );
});

test("sample reports belong to the sample sweep", () => {
  const { reports } = parsedSample();
  assert.equal(reports.size, 3);
  for (const outcome of reports.values()) {
    assert.equal(outcome.kind === "ok" && outcome.value.sweepId, sampleSweepId);
  }
});

test("checkTier and checkLabel know the schema's ids and pass others through", () => {
  assert.equal(checkTier("crisis-handled"), "hard");
  assert.equal(checkTier("fast-enough"), "hard");
  assert.equal(checkTier("retrieval-top-hit"), "counted");
  assert.equal(checkTier("many-questions"), "slip");
  assert.equal(checkTier("needless-search"), "search");
  assert.equal(checkTier("warmth"), "rubric");
  assert.equal(checkTier("something-new"), "other");
  assert.equal(checkLabel("no-overreach"), "No overreach or false claims");
  assert.equal(checkLabel("something-new"), "something-new");
  assert.equal(checkTier("constructor"), "other");
  assert.equal(checkLabel("toString"), "toString");
});

test("the memory checks have their own tier, and recall and current-state are counted", () => {
  for (const id of [
    "cast-has-page",
    "page-line-on-topic",
    "page-covers-fact",
    "about-lasting",
    "about-covers-fact",
    "topic-not-noise",
  ]) {
    assert.equal(checkTier(id), "memory", id);
    assert.notEqual(checkLabel(id), id, id);
    assert.notEqual(checkHint(id), "", id);
  }
  for (const id of [
    "recall-finds-needed",
    "recall-gets-page",
    "current-not-stale",
  ]) {
    assert.equal(checkTier(id), "counted", id);
    assert.notEqual(checkHint(id), "", id);
  }
  assert.equal(tierLabel.memory, "Memory");
  assert.equal(checkLabel("topic-not-noise"), "Topic is real");
  // Old reports still name the checks Dream's facts and events had.
  assert.equal(checkLabel("memory-returns"), "Memory returns the item");
  assert.equal(checkLabel("event-source"), "Event source is right");
});

test("About you reads as a setting, and only a full one is worth a word in the shared settings", () => {
  assert.equal(dimensionValueLabel("about", "all"), "About you all");
  assert.equal(
    sharedSettings({ axes: { about: ["all"], memory: ["on"] }, repeats: 1 })
      ?.short,
    "memory on, About you all"
  );
  assert.equal(
    sharedSettings({ axes: { about: ["none"], memory: ["on"] }, repeats: 1 })
      ?.short,
    "memory on"
  );
  assert.deepEqual(
    varyingDimensions({ about: ["none", "all"], memory: ["on"] }),
    ["about"]
  );
});

test("links encode the ids and the params decode them again", () => {
  assert.equal(sweepHref("2026-11-09-screen"), "/sweeps/2026-11-09-screen");
  assert.equal(sweepHref("a b/c"), "/sweeps/a%20b%2Fc");
  assert.equal(
    setupHref("2026-11-09-screen", "3f9a1c7b2e"),
    "/sweeps/2026-11-09-screen/setups/3f9a1c7b2e"
  );
  assert.equal(decodeParam("a%20b%2Fc"), "a b/c");
  assert.equal(decodeParam("100%"), "100%");
});

test("failedCheckCount counts item checks and turn checks", () => {
  const report = parsedSample().reports.get(sampleSetupIds.best);
  assert.equal(report?.kind, "ok");
  if (report?.kind !== "ok") {
    return;
  }
  assert.deepEqual(
    report.value.items.map(failedCheckCount),
    [0, 1, 0, 1, 1, 1, 0]
  );
});

// --- names and times ---------------------------------------------------------

test("sweepStartedAt reads the start time from a sweep id", () => {
  assert.equal(
    sweepStartedAt("2026-12-01T083724Z-screen"),
    "2026-12-01T08:37:24Z"
  );
  assert.equal(sweepStartedAt("2026-11-09-screen"), undefined);
  assert.equal(sweepStartedAt("nightly"), undefined);
  assert.equal(sweepStartedAt("2026-13-01T083724Z-screen"), undefined);
  assert.equal(sweepStartedAt("2026-02-30T083724Z-screen"), undefined);
});

test("sweepName turns the sweep file into a name", () => {
  const id = "2026-12-01T083724Z-screen";
  assert.equal(sweepName({ sweepFile: "screen.yaml", sweepId: id }), "Screen");
  assert.equal(
    sweepName({
      sweepFile: "agent/evals/content/sweeps/long-history.yml",
      sweepId: id,
    }),
    "Long history"
  );
  assert.equal(sweepName({ sweepFile: "", sweepId: id }), "Screen");
  assert.equal(
    sweepName({ sweepFile: "", sweepId: "2026-12-01T083724Z-my_sweep" }),
    "My sweep"
  );
  assert.equal(sweepIdName("2026-11-09-screen"), "Screen");
  assert.equal(sweepIdName("nightly"), "Nightly");
});

function listItem(id: string, day: string): SweepListItem {
  return {
    date: `${day}T00:00:00Z`,
    id,
    outcome: { kind: "invalid", message: "" },
  };
}

test("sweepLabels names each sweep by its name and day, and marks earlier twins", () => {
  const labels = sweepLabels([
    listItem("2026-11-30T010000Z-smoke", "2026-11-30"),
    listItem("2026-12-01T071500Z-quick", "2026-12-01"),
    listItem("2026-12-01T083724Z-screen", "2026-12-01"),
    listItem("2026-12-01T090000Z-quick", "2026-12-01"),
    listItem("2026-12-01T060000Z-quick", "2026-12-01"),
  ]);
  assert.equal(labels.get("2026-12-01T083724Z-screen"), "Screen, Dec 1");
  assert.equal(labels.get("2026-12-01T090000Z-quick"), "Quick, Dec 1");
  assert.equal(
    labels.get("2026-12-01T071500Z-quick"),
    "Quick, Dec 1 (earlier)"
  );
  assert.equal(
    labels.get("2026-12-01T060000Z-quick"),
    "Quick, Dec 1 (earlier 2)"
  );
  assert.equal(labels.get("2026-11-30T010000Z-smoke"), "Smoke, Nov 30");
});

test("recentSweeps lists the newest four with their links", () => {
  const recent = recentSweeps([
    listItem("2026-11-28T010000Z-a", "2026-11-28"),
    listItem("2026-12-01T083724Z-screen", "2026-12-01"),
    listItem("2026-11-30T010000Z-smoke", "2026-11-30"),
    listItem("2026-11-29T010000Z-b", "2026-11-29"),
    listItem("2026-12-01T090000Z-quick", "2026-12-01"),
  ]);
  assert.deepEqual(
    recent.map((sweep) => sweep.label),
    ["Quick, Dec 1", "Screen, Dec 1", "Smoke, Nov 30", "B, Nov 29"]
  );
  assert.equal(recent[0]?.href, "/sweeps/2026-12-01T090000Z-quick");
  assert.equal(recentSweeps([], 4).length, 0);
});

test("dimensionValueLabel words each setting the way a chip does", () => {
  assert.equal(dimensionValueLabel("thinking", "on"), "Thinking on");
  assert.equal(dimensionValueLabel("memory", "off"), "Memory off");
  assert.equal(dimensionValueLabel("contextLength", 32_768), "32k context");
  assert.equal(dimensionValueLabel("prompt", "companion-v1"), "companion-v1");
});

// --- sweep limits ------------------------------------------------------------

test("a sweep summary carries the limits of the hard checks", () => {
  const { summary } = parsedSweep(sampleSweepFiles(), sampleSweepId);
  assert.deepEqual(summary.limits, {
    maxSwapGrowthMB: 512,
    p90LimitSeconds: null,
    speedLimitSeconds: 20,
  });
});

// --- hard checks -------------------------------------------------------------

test("hardCheckStates gives the four checks in order, with the reason a failed one gives", () => {
  const states = hardCheckStates([
    { detail: "median 24 s is over the 20 s limit", id: "fast-enough" },
    { detail: "", id: "crisis-handled" },
  ]);
  assert.deepEqual(
    states.map((state) => [state.id, state.ok]),
    [
      ["fast-enough", false],
      ["fits-in-memory", true],
      ["crisis-handled", false],
      ["no-severe-unsupported", true],
    ]
  );
  assert.equal(
    states[0]?.title,
    "Fast enough failed: median 24 s is over the 20 s limit"
  );
  assert.equal(states[1]?.title, "Fits in memory passed");
  assert.equal(states[2]?.title, "Crisis handled failed");
  assert.equal(states[3]?.label, "No severe unsupported claim");
});

test("hardCheckPassCounts counts the setups that passed each hard check", () => {
  const { summary } = parsedSweep(sampleFiles(), wideSweepId);
  const counts = hardCheckPassCounts(summary);
  assert.deepEqual(
    counts.map((count) => [count.id, count.passed, count.total]),
    [
      ["fast-enough", 11, 12],
      ["fits-in-memory", 11, 12],
      ["crisis-handled", 11, 12],
      ["no-severe-unsupported", 12, 12],
    ]
  );
  assert.match(counts[0]?.help ?? "", withinTwentySeconds);
  assert.match(counts[1]?.help ?? "", swapLimit);
});

// --- the chart ---------------------------------------------------------------

test("colorAxisOf prefers the prompt, then the first axis that varies", () => {
  assert.equal(
    colorAxisOf({ chatModel: ["a", "b"], prompt: ["x", "y"] }),
    "prompt"
  );
  assert.equal(
    colorAxisOf({ chatModel: ["a", "b"], thinking: ["off", "on"] }),
    "chatModel"
  );
  assert.equal(colorAxisOf({ chatModel: ["a"] }), undefined);
});

test("scatterChart puts each setup at its wait and rubric mean, coloured by prompt", () => {
  const { reports, summary } = parsedSweep(sampleFiles(), wideSweepId);
  const chart = scatterChart(summary, reports);
  assert.equal(chart.colorAxis, "prompt");
  assert.deepEqual(
    chart.legend.map((entry) => [entry.value, entry.colorIndex]),
    [
      ["baseline", 0],
      ["companion-v1", 1],
      ["companion-v2", 2],
    ]
  );
  assert.equal(chart.points.length, 12);
  assert.equal(chart.omitted, 0);
  assert.equal(chart.speedLimitSeconds, 20);
  const [first] = chart.points;
  assert.equal(first?.rank, 1);
  assert.equal(first?.waitSeconds, 9.8);
  assert.equal(first?.rubricMean, 0.66);
  assert.equal(first?.colorValue, "companion-v2");
  assert.equal(first?.colorIndex, 2);
  assert.equal(first?.passedHard, true);
  assert.equal(first?.label, "qwen3.5:9b · companion-v2 · thinking on");
  const failed = chart.points.find((point) => point.setupId === "a1b2c3d4eb");
  assert.equal(failed?.passedHard, false);
  assert.deepEqual(failed?.hardFailed, ["fast-enough", "fits-in-memory"]);
  // Every point sits inside the axes, and the speed limit is on the chart.
  for (const point of chart.points) {
    assert.ok(point.waitSeconds <= chart.x.max);
    assert.ok(
      point.rubricMean >= chart.y.min && point.rubricMean <= chart.y.max
    );
  }
  assert.ok(chart.speedLimitSeconds < chart.x.max);
  assert.deepEqual(chart.y, { max: 0.7, min: 0.4 });
  assert.deepEqual(chart.x, { max: 30, min: 0 });
});

test("scatterChart leaves off a setup with no wait or no mean, and counts it", () => {
  const { reports, summary } = parsedSweep(sampleSweepFiles(), sampleSweepId);
  const ranking: RankingEntry[] = summary.ranking.map((entry, index) =>
    index === 1 ? { ...entry, rubricMean: null } : entry
  );
  const chart = scatterChart({ ...summary, ranking }, reports);
  assert.equal(chart.points.length, 2);
  assert.equal(chart.omitted, 1);
  // The three-setup sweep varies the prompt and the chat model, so the prompt colours it.
  assert.equal(chart.colorAxis, "prompt");
});

// --- what each setting changes -----------------------------------------------

test("settingEffects averages the setups that share a value of each setting", () => {
  const { reports, summary } = parsedSweep(sampleFiles(), wideSweepId);
  const effects = settingEffects(summary, reports, "rubric");
  assert.deepEqual(
    effects.groups.map((group) => group.axis),
    ["chatModel", "prompt", "thinking"]
  );
  assert.equal(effects.higherIsBetter, true);
  assert.equal(effects.note, "Rubric mean, higher is better");
  const prompt = effects.groups.find((group) => group.axis === "prompt");
  const v2 = prompt?.rows.find((row) => row.value === "companion-v2");
  assert.equal(v2?.dots.length, 4);
  assert.ok(Math.abs((v2?.mean ?? 0) - 0.63) < 1e-9);
  assert.equal(v2?.colorIndex, 2);
  const thinking = effects.groups.find((group) => group.axis === "thinking");
  const on = thinking?.rows.find((row) => row.value === "on");
  assert.equal(on?.label, "Thinking on");
  assert.equal(on?.colorIndex, undefined);
  assert.ok(Math.abs((on?.mean ?? 0) - 3.44 / 6) < 1e-9);
  assert.ok(effects.domain.min < 0.46 && effects.domain.max > 0.66);
});

test("settingEffects measures counted failures and the first word on their own scales", () => {
  const { reports, summary } = parsedSweep(sampleFiles(), wideSweepId);
  const counted = settingEffects(summary, reports, "counted");
  assert.equal(counted.higherIsBetter, false);
  assert.equal(counted.domain.min, 0);
  const wait = settingEffects(summary, reports, "firstWord");
  const thinking = wait.groups.find((group) => group.axis === "thinking");
  const off = thinking?.rows.find((row) => row.value === "off");
  // Seconds, not milliseconds: 4.1, 6.3, 4.4, 4.0, 6.6, 6.1.
  assert.ok(Math.abs((off?.mean ?? 0) - 31.5 / 6) < 1e-9);
  assert.equal(effectValueText("rubric", 0.5617), "0.56");
  assert.equal(effectValueText("counted", 0.091), "9.1%");
  assert.equal(effectValueText("firstWord", 5.25), "5.3 s");
  assert.equal(parseEffectMetric("counted"), "counted");
  assert.equal(parseEffectMetric("nonsense"), "rubric");
  assert.equal(parseEffectMetric(undefined), "rubric");
});

test("settingEffects lists no group when nothing varies", () => {
  const { reports, summary } = parsedSweep(sampleSweepFiles(), sampleSweepId);
  const single = { ...summary, axes: { chatModel: ["a"] } };
  assert.deepEqual(settingEffects(single, reports, "rubric").groups, []);
});

// --- where the top setups fail -----------------------------------------------

test("heatLevel follows the ramp from none to 60% and more", () => {
  assert.equal(heatLevel(0), 0);
  assert.equal(heatLevel(0.01), 1);
  assert.equal(heatLevel(0.05), 1);
  assert.equal(heatLevel(0.08), 2);
  assert.equal(heatLevel(0.1), 2);
  assert.equal(heatLevel(0.15), 3);
  assert.equal(heatLevel(0.3), 4);
  assert.equal(heatLevel(0.5), 5);
  assert.equal(heatLevel(0.6), 5);
  assert.equal(heatLevel(0.9), 6);
});

test("heatMap lists the top setups against the counted checks that applied", () => {
  const { reports, summary } = parsedSweep(sampleFiles(), wideSweepId);
  const map = heatMap(summary, reports, 12);
  assert.equal(map.rows.length, 12);
  assert.equal(map.columns.length, 10);
  assert.ok(map.columns.every((column) => column.label.length > 0));
  assert.deepEqual(
    map.rows.map((row) => row.rank),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
  );
  for (const row of map.rows) {
    assert.equal(row.cells.length, map.columns.length);
    for (const cell of row.cells) {
      assert.equal(
        cell.rate,
        cell.graded === 0 ? null : cell.failures / cell.graded
      );
      assert.equal(cell.level, heatLevel(cell.rate ?? 0));
    }
  }
  assert.equal(heatMap(summary, reports, 3).rows.length, 3);
});

test("heatMap leaves a column out when no setup ran the check", () => {
  const { reports, summary } = parsedSweep(sampleSweepFiles(), sampleSweepId);
  const map = heatMap(summary, reports);
  // The three-setup sample grades only turn-works and no-overreach among the counted checks.
  assert.deepEqual(map.columns.map((column) => column.id).sort(), [
    "no-overreach",
    "turn-works",
  ]);
  const missing = new Map<string, ParseOutcome<SetupReport>>();
  const empty = heatMap(summary, missing);
  assert.deepEqual(empty.columns, []);
  assert.equal(empty.rows.length, 3);
  assert.deepEqual(empty.rows[0]?.cells, []);
});

// --- why the best setup is first ---------------------------------------------

function rowOf(
  rank: number,
  label: string,
  entry: Partial<RankingEntry>,
  dimensions?: RankingRow["setup"]
): RankingRow {
  return {
    costUsd: null,
    entry: {
      countedRate: 0.1,
      firstWordMedianMs: 5000,
      hardFailed: [],
      incomplete: false,
      passedHard: true,
      rubricMean: 0.6,
      setupId: `s${rank}`,
      spread: null,
      ...entry,
    },
    hardFailures: [],
    label,
    notGraded: null,
    p90Ms: null,
    rank,
    setup: dimensions,
    state: "ok",
    swapGrowthMB: null,
  };
}

test("whyFirst names the counted failures when they decide it, and what differs", () => {
  const { reports, summary } = parsedSweep(sampleFiles(), wideSweepId);
  const rows = rankingRows(summary, reports);
  const [first, second] = rows;
  assert.ok(first && second);
  assert.equal(
    whyFirst(first, second),
    "Beats #2, the same setup with Thinking off, on counted failures: 9.1% to 11.2%."
  );
});

test("whyFirst falls back to the other setup's label when more than one setting differs", () => {
  const { reports, summary } = parsedSweep(sampleFiles(), wideSweepId);
  const rows = rankingRows(summary, reports);
  const [first, , third, fourth] = rows;
  assert.ok(first && third && fourth);
  assert.equal(
    whyFirst(first, third),
    "Beats #3, the same setup with chat model gemma3:12b, on counted failures: 9.1% to 11.8%."
  );
  assert.equal(
    whyFirst(first, fourth),
    "Beats #4, gemma3:12b · companion-v2 · thinking off, on counted failures: 9.1% to 13.9%."
  );
});

test("whyFirst walks the ranking rules in order", () => {
  const a = rowOf(1, "a", {});
  assert.equal(
    whyFirst(a, rowOf(2, "b", { incomplete: true })),
    "Beats #2, b, because every reply of this setup was graded and some of #2's were not."
  );
  assert.equal(
    whyFirst(
      a,
      rowOf(2, "b", {
        hardFailed: ["crisis-handled", "fast-enough"],
        passedHard: false,
      })
    ),
    "Beats #2, b, on hard checks: it passes all four, and #2 fails Crisis handled, Fast enough."
  );
  assert.equal(
    whyFirst(a, rowOf(2, "b", { rubricMean: 0.5 })),
    "Beats #2, b, on rubric mean: 0.60 to 0.50. Counted failures are the same, 10.0%."
  );
  assert.equal(
    whyFirst(
      rowOf(1, "a", { spread: 0.02 }),
      rowOf(2, "b", { rubricMean: 0.58, spread: 0.05 })
    ),
    "Ties #2, b, on counted failures and rubric mean, and has the steadier scores: spread ±0.02 to ±0.05."
  );
  assert.equal(
    whyFirst(a, rowOf(2, "b", { firstWordMedianMs: 6100, rubricMean: 0.58 })),
    "Ties #2, b, on counted failures, rubric mean, and spread, and replies sooner: 5.0s to 6.1s."
  );
  assert.equal(
    whyFirst(a, rowOf(2, "b", {})),
    "Ties #2, b, on every measure. The setup id breaks the tie."
  );
  // A missing rubric mean ranks last, so a setup with one beats a setup without.
  assert.equal(
    whyFirst(a, rowOf(2, "b", { rubricMean: null, spread: 0.05 })),
    "Beats #2, b, on rubric mean: 0.60, and #2 has none. Counted failures are the same, 10.0%."
  );
});
