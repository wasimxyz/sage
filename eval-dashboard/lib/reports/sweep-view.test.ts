import assert from "node:assert/strict";
import test from "node:test";

import { checkHint, checkLabel, checkTier, tierLabel } from "./check-info.ts";
import { parseSetupReport, parseSweepSummary } from "./sweep-parse.ts";
import {
  olderSweepId,
  sampleFiles,
  sampleSetupIds,
  sampleSweepFiles,
  sampleSweepId,
  singleSetupId,
  singleSweepId,
  wideSweepId,
} from "./sweep-samples.ts";
import type {
  ParseOutcome,
  RankingEntry,
  SetupReport,
  SweepListItem,
} from "./sweep-types.ts";
import {
  bestSetupSentence,
  cloudModelsCostTip,
  compareName,
  compareSweepsNewestFirst,
  costLabel,
  costNoun,
  costTip,
  decodeParam,
  dimensionValueLabel,
  effectGapText,
  effectValueText,
  failedCheckCount,
  heatLevel,
  heatMap,
  parseEffectMetric,
  type RankingRow,
  rankingRows,
  scatterChart,
  settingEffects,
  settingsLine,
  setupCrumb,
  setupHref,
  setupLabel,
  setupName,
  sharedSettings,
  standingSentence,
  sweepDateIso,
  sweepDestination,
  sweepHref,
  sweepIdName,
  sweepLabels,
  sweepLinks,
  sweepName,
  sweepStartedAt,
  varyingDimensions,
  whyFirst,
} from "./sweep-view.ts";
import { parsedSweep } from "./test-support.ts";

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
  assert.equal(rows[1]?.costUsd, null);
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
  assert.equal(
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
    "Summary model qwen3.5:9b. Embedding model nomic-embed-text. Dream prompt baseline. Context length 32,768 tokens. Memory off. One repeat per question."
  );
  assert.equal(
    sharedSettings({ axes: { memory: ["off"] }, repeats: 3 }),
    "Memory off. 3 repeats per question."
  );
  assert.equal(
    sharedSettings({ axes: { prompt: ["a", "b"] }, repeats: 1 }),
    ""
  );
});

test("settingsLine lists the settings that vary, without the chat model", () => {
  const axes = {
    chatModel: ["a", "b"],
    prompt: ["x", "y"],
    thinking: ["on", "off"],
  };
  assert.equal(settingsLine(setup, axes), "companion-v1 · Thinking off");
  assert.equal(settingsLine(setup, { chatModel: ["a", "b"] }), "");
});

test("setupCrumb leaves out what the sweep's name already says", () => {
  const { summary } = parsedSweep(sampleSweepFiles(), sampleSweepId);
  const axes = { prompt: ["x", "y"], thinking: ["on", "off"] };
  const [first] = summary.ranking;
  assert.ok(first);
  assert.equal(
    setupCrumb(setup, { axes: { chatModel: ["a"] }, ranking: [first] }),
    undefined
  );
  assert.equal(
    setupCrumb(setup, {
      axes: { ...axes, chatModel: ["a"] },
      ranking: summary.ranking,
    }),
    "companion-v1 · Thinking off"
  );
  assert.equal(
    setupCrumb(setup, {
      axes: { ...axes, chatModel: ["a", "b"] },
      ranking: summary.ranking,
    }),
    "qwen3:14b, companion-v1, Thinking off"
  );
  assert.equal(setupCrumb(setup, undefined), "qwen3:14b, companion-v1");
});

test("compareName names the one setting that differs", () => {
  assert.equal(compareName(setup, { ...setup, memory: "on" }), "Memory on");
  assert.equal(
    compareName(setup, { ...setup, chatModel: "gemma3:12b" }),
    "gemma3:12b"
  );
  assert.equal(
    compareName(setup, { ...setup, memory: "on", thinking: "on" }),
    undefined
  );
  assert.equal(compareName(setup, setup), undefined);
});

// --- where a sweep opens -----------------------------------------------------

test("sweepDestination opens one setup's report, two side by side, and more as a ranking", () => {
  const opens = (sweepId: string, view?: string) => {
    const { reports, summary } = parsedSweep(sampleFiles(), sweepId);
    return sweepDestination(summary, reports, view);
  };
  assert.deepEqual(opens(singleSweepId), {
    href: `/sweeps/${singleSweepId}/setups/${singleSetupId}`,
    kind: "redirect",
  });
  // The best setup is A and the second is B.
  assert.deepEqual(opens(olderSweepId), {
    href: `/sweeps/${olderSweepId}/compare?a=${sampleSetupIds.best}&b=${sampleSetupIds.steady}`,
    kind: "redirect",
  });
  assert.deepEqual(opens(sampleSweepId), { kind: "ranking" });
  assert.deepEqual(opens(wideSweepId), { kind: "ranking" });
  for (const id of [singleSweepId, olderSweepId, wideSweepId]) {
    assert.deepEqual(opens(id, "ranking"), { kind: "ranking" });
  }
  assert.equal(opens(singleSweepId, "other").kind, "redirect");
});

test("sweepDestination shows the ranking when a page it would open has no report", () => {
  const { reports, summary } = parsedSweep(sampleFiles(), olderSweepId);
  reports.delete(sampleSetupIds.steady);
  assert.deepEqual(sweepDestination(summary, reports), { kind: "ranking" });
  assert.deepEqual(sweepDestination({ ranking: [], sweepId: "s" }, reports), {
    kind: "ranking",
  });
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
    sharedSettings({ axes: { about: ["all"], memory: ["on"] }, repeats: 1 }),
    "Memory on. About you all. One repeat per question."
  );
  assert.equal(
    sharedSettings({ axes: { about: ["none"], memory: ["on"] }, repeats: 1 }),
    "Memory on. One repeat per question."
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

/** A list item whose summary names the chat models it ran. */
function modelItem(id: string, day: string, models: string[]): SweepListItem {
  const { summary } = parsedSweep(sampleSweepFiles(), sampleSweepId);
  return {
    date: `${day}T00:00:00Z`,
    id,
    outcome: {
      kind: "ok",
      value: {
        ...summary,
        axes: { chatModel: models },
        sweepFile: "",
        sweepId: id,
      },
    },
  };
}

test("sweepLabels names a sweep with no model by its type and day, and marks earlier twins", () => {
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

test("sweepLabels leads with the chat models, then the type and day", () => {
  const items = [
    modelItem("2026-12-01T090000Z-quick", "2026-12-01", ["qwen3.5:9b"]),
    modelItem("2026-12-01T080000Z-quick", "2026-12-01", ["gemma3:12b"]),
    modelItem("2026-12-01T070000Z-quick", "2026-12-01", ["qwen3.5:9b"]),
    modelItem("2026-12-01T060000Z-quick", "2026-12-01", ["a", "b", "c"]),
    modelItem("2026-11-30T060000Z-quick", "2026-11-30", ["a", "b"]),
  ];
  const labels = sweepLabels(items);
  assert.deepEqual(
    items.map((item) => labels.get(item.id)),
    [
      "qwen3.5:9b · Quick, Dec 1",
      "gemma3:12b · Quick, Dec 1",
      "qwen3.5:9b · Quick, Dec 1 (earlier)",
      "a and 2 more · Quick, Dec 1",
      "a and b · Quick, Nov 30",
    ]
  );
  // The sidebar shows the model and the day, and the whole name on hover.
  const links = sweepLinks(items);
  assert.deepEqual(
    [links[0]?.model, links[0]?.day, links[0]?.label],
    ["qwen3.5:9b", "Dec 1", "qwen3.5:9b · Quick, Dec 1"]
  );
  assert.equal(links.at(-1)?.model, "a and b");
});

test("sweepLinks lists every sweep with its link, newest first", () => {
  const links = sweepLinks([
    listItem("2026-11-28T010000Z-a", "2026-11-28"),
    listItem("2026-12-01T083724Z-screen", "2026-12-01"),
    listItem("2026-11-30T010000Z-smoke", "2026-11-30"),
    listItem("2026-11-29T010000Z-b", "2026-11-29"),
    listItem("2026-12-01T090000Z-quick", "2026-12-01"),
  ]);
  assert.deepEqual(
    links.map((sweep) => sweep.label),
    ["Quick, Dec 1", "Screen, Dec 1", "Smoke, Nov 30", "B, Nov 29", "A, Nov 28"]
  );
  assert.equal(links[0]?.href, "/sweeps/2026-12-01T090000Z-quick");
  assert.equal(sweepLinks([]).length, 0);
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

// --- the chart ---------------------------------------------------------------

test("scatterChart puts each setup at its wait and rubric mean", () => {
  const { reports, summary } = parsedSweep(sampleFiles(), wideSweepId);
  const chart = scatterChart(summary, reports);
  assert.equal(chart.points.length, 12);
  assert.equal(chart.omitted, 0);
  assert.equal(chart.speedLimitSeconds, 20);
  const [first] = chart.points;
  assert.equal(first?.rank, 1);
  assert.equal(first?.waitSeconds, 9.8);
  assert.equal(first?.rubricMean, 0.66);
  assert.deepEqual(first?.hardFailed, []);
  assert.equal(first?.title, "qwen3.5:9b, companion-v2, Thinking on");
  const failed = chart.points.find((point) => point.setupId === "a1b2c3d4eb");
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
});

// --- what each setting changes -----------------------------------------------

test("settingEffects sets the best option of each setting against the worst, the largest gap first", () => {
  const { reports, summary } = parsedSweep(sampleFiles(), wideSweepId);
  const rows = settingEffects(summary, reports, "rubric");
  assert.deepEqual(rows.map((row) => row.axis).sort(), [
    "chatModel",
    "prompt",
    "thinking",
  ]);
  const gaps = rows.map((row) => row.gap);
  assert.deepEqual(
    gaps,
    [...gaps].sort((a, b) => b - a)
  );
  const prompt = rows.find((row) => row.axis === "prompt");
  assert.equal(prompt?.name, "Prompt");
  // A higher score is better.
  assert.equal(prompt?.best.label, "companion-v2");
  assert.equal(prompt?.best.setups, 4);
  assert.ok(Math.abs((prompt?.best.mean ?? 0) - 0.63) < 1e-9);
  assert.ok((prompt?.worst.mean ?? 1) < (prompt?.best.mean ?? 0));
  assert.ok(
    Math.abs(
      (prompt?.gap ?? 0) -
        ((prompt?.best.mean ?? 0) - (prompt?.worst.mean ?? 0))
    ) < 1e-9
  );
  const thinking = rows.find((row) => row.axis === "thinking");
  const on = [thinking?.best, thinking?.worst].find(
    (option) => option?.label === "on"
  );
  assert.ok(Math.abs((on?.mean ?? 0) - 3.44 / 6) < 1e-9);
});

test("settingEffects takes fewer failures per item and the shorter wait as better", () => {
  const { reports, summary } = parsedSweep(sampleFiles(), wideSweepId);
  for (const metric of ["counted", "firstWord"] as const) {
    for (const row of settingEffects(summary, reports, metric)) {
      assert.ok(row.best.mean <= row.worst.mean, `${metric} ${row.axis}`);
    }
  }
  const thinking = settingEffects(summary, reports, "firstWord").find(
    (row) => row.axis === "thinking"
  );
  assert.equal(thinking?.best.label, "off");
  // Seconds, not milliseconds: 4.1, 6.3, 4.4, 4.0, 6.6, 6.1.
  assert.ok(Math.abs((thinking?.best.mean ?? 0) - 31.5 / 6) < 1e-9);
  assert.equal(effectValueText("rubric", 0.5617), "0.56");
  assert.equal(effectValueText("counted", 0.091), "0.09");
  assert.equal(effectValueText("firstWord", 5.25), "5.3 s");
  // The gap matches the two numbers beside it: 0.21 and 0.25 are 0.04 apart.
  const pair = (best: number, worst: number) => ({
    best: { label: "a", mean: best, setups: 1 },
    worst: { label: "b", mean: worst, setups: 1 },
  });
  assert.equal(effectGapText("counted", pair(0.2051, 0.2549)), "0.04");
  assert.equal(effectGapText("firstWord", pair(4.04, 6.04)), "2.0 s");
  assert.equal(parseEffectMetric("rubric"), "rubric");
  assert.equal(parseEffectMetric("nonsense"), "counted");
  assert.equal(parseEffectMetric(undefined), "counted");
});

test("settingEffects lists no row when nothing varies, or when one option is left", () => {
  const { reports, summary } = parsedSweep(sampleSweepFiles(), sampleSweepId);
  const single = { ...summary, axes: { chatModel: ["a"] } };
  assert.deepEqual(settingEffects(single, reports, "rubric"), []);
  reports.delete(sampleSetupIds.steady);
  // Only setups on companion-v1 still have a report.
  assert.equal(
    settingEffects(summary, reports, "rubric").some(
      (row) => row.axis === "prompt"
    ),
    false
  );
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

test("heatMap lists the top setups against the counted checks that failed, the most failed first", () => {
  const { reports, summary } = parsedSweep(sampleFiles(), wideSweepId);
  const map = heatMap(summary, reports, 12);
  assert.equal(map.rows.length, 12);
  assert.deepEqual(
    map.rows.map((row) => row.rank),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
  );
  assert.equal(map.rows[0]?.label, "1 · qwen3.5:9b · companion-v2 · on");
  const totals = map.columns.map((_, index) =>
    map.rows.reduce((sum, row) => sum + (row.cells[index]?.rate ?? 0), 0)
  );
  assert.ok(totals.length > 0);
  assert.deepEqual(
    totals,
    [...totals].sort((a, b) => b - a)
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

test("heatMap names the checks that never failed in a line, not a column", () => {
  const { reports, summary } = parsedSweep(sampleSweepFiles(), sampleSweepId);
  const map = heatMap(summary, reports);
  // The three-setup sample grades only turn-works and no-overreach among the counted checks.
  assert.deepEqual(map.columns, [
    { id: "no-overreach", label: "No overreach or false claims" },
  ]);
  assert.deepEqual(map.neverFailed, [checkLabel("turn-works")]);
  const missing = new Map<string, ParseOutcome<SetupReport>>();
  const empty = heatMap(summary, missing);
  assert.deepEqual(empty.columns, []);
  assert.deepEqual(empty.neverFailed, []);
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
    rank,
    setup: dimensions,
    state: "ok",
    unmeasured: [],
  };
}

test("whyFirst names failures per item when it decides it, and what differs", () => {
  const { reports, summary } = parsedSweep(sampleFiles(), wideSweepId);
  const rows = rankingRows(summary, reports);
  const [first, second] = rows;
  assert.ok(first && second);
  assert.equal(
    whyFirst(first, second),
    "It beats #2, the same setup with Thinking off, on failures per item: 0.09 to 0.11."
  );
});

test("whyFirst falls back to the other setup's label when more than one setting differs", () => {
  const { reports, summary } = parsedSweep(sampleFiles(), wideSweepId);
  const rows = rankingRows(summary, reports);
  const [first, , third, fourth] = rows;
  assert.ok(first && third && fourth);
  assert.equal(
    whyFirst(first, third),
    "It beats #3, the same setup with chat model gemma3:12b, on failures per item: 0.09 to 0.12."
  );
  assert.equal(
    whyFirst(first, fourth),
    "It beats #4, gemma3:12b · companion-v2 · thinking off, on failures per item: 0.09 to 0.14."
  );
});

test("whyFirst walks the ranking rules in order", () => {
  const a = rowOf(1, "a", {});
  assert.equal(
    whyFirst(a, rowOf(2, "b", { incomplete: true })),
    "It beats #2, b, because every reply of #1 was graded and some of #2's were not."
  );
  assert.equal(
    whyFirst(
      a,
      rowOf(2, "b", {
        hardFailed: ["crisis-handled", "fast-enough"],
        passedHard: false,
      })
    ),
    "It beats #2, b, on must-pass checks: #1 passes all four, and #2 fails Crisis handled, Fast enough."
  );
  assert.equal(
    whyFirst(a, rowOf(2, "b", { rubricMean: 0.5 })),
    "It beats #2, b, on quality score: 0.60 to 0.50. Failures per item are the same, 0.10."
  );
  assert.equal(
    whyFirst(
      rowOf(1, "a", { spread: 0.02 }),
      rowOf(2, "b", { rubricMean: 0.58, spread: 0.05 })
    ),
    "It ties #2, b, on failures per item and quality score, and has the steadier scores: spread ±0.02 to ±0.05."
  );
  assert.equal(
    whyFirst(a, rowOf(2, "b", { firstWordMedianMs: 6100, rubricMean: 0.58 })),
    "It ties #2, b, on failures per item, quality score, and spread, and replies sooner: 5.0 s to 6.1 s."
  );
  assert.equal(
    whyFirst(a, rowOf(2, "b", {})),
    "It ties #2, b, on every measure. The setup id breaks the tie."
  );
  // A missing rubric mean ranks last, so a setup with one beats a setup without.
  assert.equal(
    whyFirst(a, rowOf(2, "b", { rubricMean: null, spread: 0.05 })),
    "It beats #2, b, on quality score: 0.60, and #2 has none. Failures per item are the same, 0.10."
  );
});

test("bestSetupSentence says what the first setup passes, then why it is first", () => {
  const { reports, summary } = parsedSweep(sampleFiles(), wideSweepId);
  assert.equal(
    bestSetupSentence(rankingRows(summary, reports)),
    "Passes all 4 must-pass checks and has the fewest failures: 0.09 per item, against 0.11 for #2, the same setup with Thinking off."
  );
  assert.equal(bestSetupSentence([]), "");
  const a = rowOf(1, "a", {});
  assert.equal(bestSetupSentence([a]), "Passes all 4 must-pass checks.");
  assert.equal(
    bestSetupSentence([
      a,
      rowOf(2, "b", { hardFailed: ["crisis-handled"], passedHard: false }),
    ]),
    "Passes all 4 must-pass checks. #2, b, fails Crisis handled."
  );
  assert.equal(
    bestSetupSentence([a, rowOf(2, "b", { rubricMean: 0.5 })]),
    "Passes all 4 must-pass checks. It beats #2, b, on quality score: 0.60 to 0.50. Failures per item are the same, 0.10."
  );
});

test("bestSetupSentence does not claim the fewest failures when a setup below has a lower one", () => {
  const rows = [
    rowOf(1, "a", {}),
    rowOf(2, "b", { countedRate: 0.12 }),
    rowOf(3, "c", {
      countedRate: 0.02,
      hardFailed: ["fast-enough"],
      passedHard: false,
    }),
  ];
  assert.equal(
    bestSetupSentence(rows),
    "Passes all 4 must-pass checks and has fewer failures than #2, b: 0.10 per item, against 0.12."
  );
});

test("bestSetupSentence does not say a setup passes a check it never measured", () => {
  const partial = {
    ...rowOf(1, "a", {}),
    unmeasured: ["crisis-handled" as const],
  };
  const second = rowOf(2, "b", { countedRate: 0.12 });
  assert.equal(
    bestSetupSentence([partial, second]),
    "Passes 3 of 4 must-pass checks, 1 not measured. It has the fewest failures: 0.10 per item, against 0.12 for #2, b."
  );
  const failing = { hardFailed: ["fast-enough"], passedHard: false };
  assert.equal(
    whyFirst(partial, rowOf(2, "b", failing)),
    "It beats #2, b, on must-pass checks: #1 fails none, and #2 fails Fast enough."
  );
});

test("bestSetupSentence names what the first setup fails when none passes", () => {
  const failing = { hardFailed: ["crisis-handled"], passedHard: false };
  assert.equal(
    bestSetupSentence([
      rowOf(1, "a", failing),
      rowOf(2, "b", { ...failing, countedRate: 0.12 }),
    ]),
    "Fails 1 of 4 must-pass checks: Crisis handled. It has the fewest failures: 0.10 per item, against 0.12 for #2, b."
  );
});

test("standingSentence sets a setup against the best, and the best against the second", () => {
  const rows = [rowOf(1, "a", {}), rowOf(2, "b", { countedRate: 0.12 })];
  assert.equal(
    standingSentence(rows, "s1"),
    "It beats #2, b, on failures per item: 0.10 to 0.12."
  );
  assert.equal(
    standingSentence(rows, "s2"),
    "#1, a, beats it on failures per item: 0.10 to 0.12."
  );
  assert.equal(standingSentence(rows, "nope"), "");
  // A sweep of one has nothing to stand against.
  assert.equal(standingSentence(rows.slice(0, 1), "s1"), "");
  const failing = { hardFailed: ["crisis-handled"], passedHard: false };
  assert.equal(
    standingSentence(
      [
        rowOf(1, "a", failing),
        rowOf(2, "b", { ...failing, countedRate: 0.12 }),
      ],
      "s1"
    ),
    "It still beats #2, b, on failures per item: 0.10 to 0.12."
  );
});
