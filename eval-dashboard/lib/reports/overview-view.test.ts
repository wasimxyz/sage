import assert from "node:assert/strict";
import test from "node:test";

import { hardCheckIds } from "./check-info.ts";
import {
  alwaysFailedChecks,
  filterSweeps,
  hardFailedWords,
  historyCharts,
  historyResult,
  historySetups,
  pageNumbers,
  pageOf,
  parseDateRange,
  passedText,
  sweepFileKey,
  sweepFileOptions,
  sweepHeadline,
  topSetupParts,
} from "./overview-view.ts";
import { setupHistoryPoints } from "./setup-view.ts";
import { parseSetupReport, parseSweepSummary } from "./sweep-parse.ts";
import {
  olderSweepId,
  sampleFiles,
  sampleSetupIds,
  sampleSweepId,
  wideSweepId,
} from "./sweep-samples.ts";
import type { SweepListItem } from "./sweep-types.ts";

/** The sample sweeps as the loader lists them, newest first, with the top setup's settings. */
function listItems(): SweepListItem[] {
  const files = sampleFiles();
  return [wideSweepId, sampleSweepId, olderSweepId].map((id) => {
    const text = files[`${id}.sweep.json`];
    assert.ok(text);
    const outcome = parseSweepSummary(text);
    assert.equal(outcome.kind, "ok");
    const top = outcome.kind === "ok" ? outcome.value.ranking.at(0) : undefined;
    const reportText =
      top === undefined
        ? undefined
        : files[`${id}__${top.setupId}.report.json`];
    const report =
      reportText === undefined ? undefined : parseSetupReport(reportText);
    return {
      date: `${id.slice(0, 10)}T00:00:00Z`,
      id,
      outcome,
      startedAt: id.includes("T")
        ? `${id.slice(0, 10)}T${id.slice(11, 13)}:${id.slice(13, 15)}:${id.slice(15, 17)}Z`
        : undefined,
      top:
        top === undefined
          ? undefined
          : {
              entry: top,
              label: top.setupId,
              setup: report?.kind === "ok" ? report.value.setup : undefined,
            },
    };
  });
}

test("sweepHeadline reads the best setup's numbers and counts the setups that passed every hard check", () => {
  const [wide, three] = listItems();
  assert.equal(wide?.outcome.kind, "ok");
  assert.equal(three?.outcome.kind, "ok");
  if (wide?.outcome.kind !== "ok" || three?.outcome.kind !== "ok") {
    return;
  }
  assert.deepEqual(sweepHeadline(wide.outcome.value), {
    bestCounted: 0.091,
    bestRubric: 0.66,
    hours: 11,
    hoursEstimated: false,
    passedHard: 10,
    setups: 12,
  });
  // The best setup is the first in the ranking, not the lowest number in it.
  const best = sweepHeadline(three.outcome.value);
  assert.equal(best.bestCounted, 0.04);
  assert.equal(best.bestRubric, 0.78);
  assert.equal(best.passedHard, 2);
});

test("sweepHeadline falls back to the estimate when the sweep did not finish", () => {
  const [wide] = listItems();
  assert.equal(wide?.outcome.kind, "ok");
  if (wide?.outcome.kind !== "ok") {
    return;
  }
  const headline = sweepHeadline({
    ...wide.outcome.value,
    actual: { costUsd: null, hours: null },
  });
  assert.equal(headline.hours, 12);
  assert.equal(headline.hoursEstimated, true);
  const empty = sweepHeadline({ ...wide.outcome.value, ranking: [] });
  assert.equal(empty.bestCounted, null);
  assert.equal(empty.bestRubric, null);
  assert.equal(empty.setups, 0);
});

test("topSetupParts names the chat model and lists the other settings that vary", () => {
  const [wide] = listItems();
  assert.ok(wide);
  assert.deepEqual(topSetupParts(wide), {
    detail: "companion-v2 · Thinking on",
    name: "qwen3.5:9b",
  });
  assert.deepEqual(
    topSetupParts({
      ...wide,
      top:
        wide.top === undefined ? undefined : { ...wide.top, setup: undefined },
    }),
    { detail: "", name: "a1b2c3d4e1" }
  );
  assert.equal(topSetupParts({ ...wide, top: undefined }), undefined);
});

test("sweepFileKey drops the folder and the extension, and falls back to the id", () => {
  const [wide] = listItems();
  assert.ok(wide);
  assert.equal(sweepFileKey(wide), "screen");
  assert.equal(
    sweepFileKey({
      id: "2026-11-10T031500Z-smoke-test",
      outcome: { kind: "invalid", message: "x" },
    }),
    "smoke-test"
  );
  assert.equal(
    sweepFileKey({
      ...wide,
      outcome:
        wide.outcome.kind === "ok"
          ? {
              kind: "ok",
              value: {
                ...wide.outcome.value,
                sweepFile: "agent/evals/sweeps/quick.yaml",
              },
            }
          : wide.outcome,
    }),
    "quick"
  );
});

test("sweepFileOptions counts the sweeps of each file, the newest file first", () => {
  assert.deepEqual(sweepFileOptions(listItems()), [
    { count: 2, key: "screen" },
    { count: 1, key: "quick" },
  ]);
});

test("filterSweeps keeps one sweep file and the sweeps from the last days", () => {
  const items = listItems();
  const now = new Date("2026-11-20T00:00:00Z");
  assert.equal(filterSweeps(items, { now, range: "all" }).length, 3);
  assert.deepEqual(
    filterSweeps(items, { file: "screen", now, range: "all" }).map(
      (item) => item.id
    ),
    [wideSweepId, sampleSweepId]
  );
  assert.deepEqual(
    filterSweeps(items, { now, range: "14" }).map((item) => item.id),
    [wideSweepId, sampleSweepId]
  );
  assert.deepEqual(
    filterSweeps(items, {
      now: new Date("2026-12-10T00:00:00Z"),
      range: "30",
    }).map((item) => item.id),
    [wideSweepId]
  );
  // A sweep with no date only shows when every date does.
  const undated: SweepListItem[] = [
    { id: "nightly", outcome: { kind: "invalid", message: "x" } },
  ];
  assert.equal(filterSweeps(undated, { now, range: "14" }).length, 0);
  assert.equal(filterSweeps(undated, { now, range: "all" }).length, 1);
});

test("parseDateRange reads the address and falls back to every date", () => {
  assert.equal(parseDateRange("14"), "14");
  assert.equal(parseDateRange("30"), "30");
  assert.equal(parseDateRange("90"), "all");
  assert.equal(parseDateRange(undefined), "all");
});

test("historySetups puts the setup that ran in the most sweeps first", () => {
  const items = listItems().filter((item) => item.id !== wideSweepId);
  const setups = historySetups(items);
  assert.deepEqual(
    setups.map((setup) => [setup.setupId, setup.appearances]),
    [
      [sampleSetupIds.best, 2],
      [sampleSetupIds.steady, 2],
      [sampleSetupIds.slow, 1],
    ]
  );
});

test("historySetups breaks a tie toward the newest sweep's best setup", () => {
  // Every setup of the screen sweeps ran once: the wide sweep's best comes first.
  const screen = listItems().filter((item) => sweepFileKey(item) === "screen");
  const [first] = historySetups(screen);
  assert.equal(first?.setupId, "a1b2c3d4e1");
});

test("historyCharts draws counted failures and rubric mean for each sweep, oldest first", () => {
  const items = listItems().filter((item) => item.id !== wideSweepId);
  const points = setupHistoryPoints(sampleSetupIds.best, items);
  const [counted, rubric] = historyCharts(points);
  assert.equal(counted?.id, "counted");
  assert.deepEqual(
    counted?.points.map((point) => [point.axisLabel, point.valueText]),
    [
      ["Nov 2, 9:00 AM", "0.07"],
      ["Nov 9", "0.04"],
    ]
  );
  assert.equal(counted?.latestText, "0.04");
  assert.deepEqual(counted?.domain, [0, 0.1]);
  assert.deepEqual(counted?.ticks, [0, 0.05, 0.1]);
  assert.equal(
    counted?.points[0]?.title,
    "Nov 2, 9:00 AM UTC, qwen3:14b and qwen3.5:9b · Quick, Nov 2: 0.07"
  );
  assert.equal(rubric?.id, "rubric");
  assert.deepEqual(
    rubric?.points.map((point) => point.valueText),
    ["0.74", "0.78"]
  );
  assert.deepEqual(rubric?.domain, [0.7, 0.8]);
  assert.equal(rubric?.latestText, "0.78");
});

test("historyCharts leaves a sweep with no rubric mean off the second line", () => {
  const items = listItems().filter((item) => item.id !== wideSweepId);
  const points = setupHistoryPoints(sampleSetupIds.best, items);
  const [first, second] = points;
  assert.ok(first && second);
  const [counted, rubric] = historyCharts([
    { ...first, entry: { ...first.entry, rubricMean: null } },
    second,
  ]);
  assert.equal(counted?.points.length, 2);
  assert.equal(rubric?.points.length, 1);
  // A line with no point at all is left out.
  assert.deepEqual(historyCharts([]), []);
  const unscored = historyCharts([
    { ...first, entry: { ...first.entry, rubricMean: null } },
  ]);
  assert.deepEqual(
    unscored.map((chart) => chart.id),
    ["counted"]
  );
});

test("hardFailedWords names the failed checks in a few words, in the icons' order", () => {
  assert.equal(hardFailedWords([]), "");
  assert.equal(
    hardFailedWords(["crisis-handled", "fast-enough", "fits-in-memory"]),
    "Speed, memory, crisis"
  );
  assert.equal(hardFailedWords(["no-severe-unsupported"]), "Unsupported claim");
  assert.equal(hardFailedWords(["something-new"]), "Something-new");
});

test("historyResult and passedText say when a check was not measured", () => {
  const failed = { hardFailed: ["crisis-handled"] };
  const none = { hardFailed: [] };
  assert.deepEqual(historyResult(failed, { unmeasured: [] }), {
    state: "fail",
    text: "Crisis",
  });
  assert.equal(historyResult(none, { unmeasured: [] }).text, "None");
  assert.deepEqual(historyResult(none, { unmeasured: ["crisis-handled"] }), {
    state: "partial",
    text: "None, 1 not measured",
  });
  assert.equal(
    historyResult(none, { unmeasured: hardCheckIds }).text,
    "Not measured"
  );
  const all = { passedHard: 2, setups: 2 };
  assert.equal(passedText(all, []), "2 of 2");
  assert.equal(passedText(all, ["crisis-handled"]), "2 of 2");
  assert.equal(passedText(all, hardCheckIds), "—");
  assert.equal(
    passedText({ passedHard: 1, setups: 2 }, hardCheckIds),
    "1 of 2"
  );
});

test("alwaysFailedChecks names the hard checks every sweep failed", () => {
  const point = (hardFailed: string[]) => ({
    entry: {
      countedRate: 0.1,
      firstWordMedianMs: 1000,
      hardFailed,
      incomplete: false,
      passedHard: hardFailed.length === 0,
      rubricMean: 0.5,
      setupId: "s",
      spread: null,
    },
  });
  assert.deepEqual(
    alwaysFailedChecks([
      point(["crisis-handled", "fast-enough"]),
      point(["fast-enough", "fits-in-memory", "crisis-handled"]),
    ]),
    ["Fast enough", "Crisis handled"]
  );
  assert.deepEqual(alwaysFailedChecks([point(["crisis-handled"])]), []);
  assert.deepEqual(alwaysFailedChecks([point([]), point(["fast-enough"])]), []);
});

test("pageOf cuts a page, and keeps to the pages there are", () => {
  const items = Array.from({ length: 23 }, (_, index) => index);
  assert.deepEqual(pageOf(items, undefined, 10), {
    items: items.slice(0, 10),
    page: 1,
    pages: 3,
    start: 0,
  });
  assert.deepEqual(pageOf(items, "3", 10).items, [20, 21, 22]);
  assert.equal(pageOf(items, "9", 10).page, 3);
  assert.equal(pageOf(items, "0", 10).page, 1);
  assert.equal(pageOf(items, "two", 10).page, 1);
  assert.deepEqual(pageOf([], "2", 10), {
    items: [],
    page: 1,
    pages: 1,
    start: 0,
  });
});

test("pageNumbers keeps the ends and the pages around the open one", () => {
  assert.deepEqual(pageNumbers(1, 3), [1, 2, 3]);
  assert.deepEqual(pageNumbers(1, 9), [1, 2, null, 9]);
  assert.deepEqual(pageNumbers(5, 9), [1, null, 4, 5, 6, null, 9]);
});
