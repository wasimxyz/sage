import assert from "node:assert/strict";
import test from "node:test";

import { hardCheckIds } from "./check-info.ts";
import type { ListedSweep } from "./must-pass.ts";
import {
  latestDefaultSweeps,
  modelFailures,
  modelHeatLevel,
  pageNumbers,
  pageOf,
  passedText,
  sweepHeadline,
} from "./overview-view.ts";
import { parseSetupReport, parseSweepSummary } from "./sweep-parse.ts";
import { sampleFiles, sampleSweepId, wideSweepId } from "./sweep-samples.ts";
import type { SetupReport, SweepData, SweepSummary } from "./sweep-types.ts";

function sampleSummary(id: string): SweepSummary {
  const outcome = parseSweepSummary(sampleFiles()[`${id}.sweep.json`] ?? "");
  assert.ok(outcome.kind === "ok");
  return outcome.value;
}

test("sweepHeadline reads the best setup's numbers and counts the setups that passed every hard check", () => {
  assert.deepEqual(sweepHeadline(sampleSummary(wideSweepId)), {
    bestCounted: 0.091,
    bestRubric: 0.66,
    passedHard: 10,
    setups: 12,
  });
  // The best setup is the first in the ranking, not the lowest number in it.
  const best = sweepHeadline(sampleSummary(sampleSweepId));
  assert.equal(best.bestCounted, 0.04);
  assert.equal(best.bestRubric, 0.78);
  assert.equal(best.passedHard, 2);
});

test("sweepHeadline has no numbers when nothing was ranked", () => {
  const empty = sweepHeadline({ ranking: [] });
  assert.equal(empty.bestCounted, null);
  assert.equal(empty.bestRubric, null);
  assert.equal(empty.setups, 0);
});

test("passedText has no count when nothing was measured and nothing failed", () => {
  const all = { passedHard: 2, setups: 2 };
  assert.equal(passedText(all, []), "2 of 2");
  assert.equal(passedText(all, ["crisis-handled"]), "2 of 2");
  assert.equal(passedText(all, hardCheckIds), "—");
  assert.equal(
    passedText({ passedHard: 1, setups: 2 }, hardCheckIds),
    "1 of 2"
  );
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

function listed(
  id: string,
  chatModel: string[],
  sweepFile = "default.yaml"
): ListedSweep {
  return {
    id,
    outcome: {
      kind: "ok",
      value: {
        ...sampleSummary(sampleSweepId),
        axes: { chatModel },
        sweepFile,
      },
    },
    unmeasured: [],
  };
}

test("latestDefaultSweeps keeps the newest Default sweep of each model", () => {
  const sweeps = [
    listed("memory", ["a"], "memory.yaml"),
    listed("newest", ["a"]),
    listed("both", ["a", "b"]),
    listed("oldest", ["b"]),
  ];
  assert.deepEqual(
    latestDefaultSweeps(sweeps).map((item) => item.id),
    ["newest", "both"]
  );
});

test("modelHeatLevel follows the whole percent a cell shows", () => {
  assert.equal(modelHeatLevel(0), 0);
  assert.equal(modelHeatLevel(0.001), 1);
  assert.equal(modelHeatLevel(0.104), 1);
  assert.equal(modelHeatLevel(0.11), 2);
  assert.equal(modelHeatLevel(0.25), 3);
  assert.equal(modelHeatLevel(0.3), 4);
});

/** A sweep of one setup per entry, in ranking order, with the failures of one check. */
function sweepOf(
  id: string,
  setups: readonly { failures: number; model: string }[]
): SweepData {
  const file = Object.entries(sampleFiles()).find(
    ([name]) =>
      name.startsWith(`${sampleSweepId}__`) && name.endsWith(".report.json")
  );
  const outcome = parseSetupReport(file?.[1] ?? "");
  assert.ok(outcome.kind === "ok");
  const base = outcome.value;
  const summary = sampleSummary(sampleSweepId);
  const [entry] = summary.ranking;
  assert.ok(entry !== undefined);
  const reports = setups.map(
    ({ failures, model }, index): SetupReport => ({
      ...base,
      setup: { ...base.setup, chatModel: model },
      setupId: `${id}-${index}`,
      summary: {
        ...base.summary,
        countedByCheck: [
          { failures, graded: 10, id: "journal-right", rate: failures / 10 },
          { failures: 0, graded: 10, id: "no-overreach", rate: 0 },
        ],
        countedRate: failures / 10,
      },
    })
  );
  return {
    id,
    reports: new Map(
      reports.map((report) => [report.setupId, { kind: "ok", value: report }])
    ),
    summary: {
      kind: "ok",
      value: {
        ...summary,
        ranking: reports.map(({ setupId }) => ({ ...entry, setupId })),
      },
    },
  };
}

test("modelFailures takes each model's best setup from its newest sweep, and names the checks no model failed", () => {
  const { columns, neverFailed, rows } = modelFailures([
    sweepOf("new", [
      { failures: 4, model: "a" },
      { failures: 1, model: "a" },
    ]),
    sweepOf("old", [
      { failures: 0, model: "a" },
      { failures: 2, model: "b" },
    ]),
  ]);
  assert.deepEqual(
    columns.map((column) => column.id),
    ["journal-right"]
  );
  assert.deepEqual(neverFailed, ["No overreach or false claims"]);
  assert.deepEqual(
    rows.map((row) => row.notGraded),
    [[], []]
  );
  assert.deepEqual(
    rows.map((row) => [row.model, row.setupId, row.cells[0]?.rate]),
    [
      ["b", "old-1", 0.2],
      ["a", "new-0", 0.4],
    ]
  );
});

test("modelFailures says which check a model was not graded on, so it is not a pass", () => {
  const graded = sweepOf("new", [{ failures: 1, model: "a" }]);
  const partly = sweepOf("old", [{ failures: 2, model: "b" }]);
  const outcome = partly.reports.get("old-0");
  assert.ok(outcome?.kind === "ok");
  const { summary } = outcome.value;
  summary.countedByCheck = summary.countedByCheck.filter(
    (check) => check.id !== "no-overreach"
  );
  const { neverFailed, rows } = modelFailures([graded, partly]);
  assert.deepEqual(neverFailed, ["No overreach or false claims"]);
  assert.deepEqual(
    rows.map((row) => row.notGraded),
    [[], neverFailed]
  );
});
