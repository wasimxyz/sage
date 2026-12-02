import assert from "node:assert/strict";
import test from "node:test";

import {
  sampleMarksText,
  sampleSetupIds,
  sampleSweepFiles,
  sampleSweepId,
} from "./sweep-samples.ts";
import { parsedSweep, reportOf } from "./test-support.ts";
import { parseMarks } from "./training.ts";
import { markRows } from "./training-view.ts";

const parsed = parsedSweep(sampleSweepFiles(), sampleSweepId);
const reports = [
  reportOf(parsed, sampleSetupIds.best),
  reportOf(parsed, sampleSetupIds.steady),
];
const lookup = {
  axes: () => parsed.summary.axes,
  report: (sweepId: string, setupId: string) =>
    reports.find(
      (report) => report.sweepId === sweepId && report.setupId === setupId
    ),
};

test("the table names each mark's item, person, kind, setup, source, and rubric mean", () => {
  const rows = markRows(parseMarks(sampleMarksText()), lookup);
  assert.equal(rows.length, 7);
  const [first, rewrite, compare] = rows;
  assert.equal(first?.item, "wedding-costs");
  assert.equal(first?.person, "engaged, exchange 2");
  assert.equal(first?.kind, "Venting");
  assert.equal(first?.typeLabel, "Good");
  assert.equal(first?.source, "Marked in reader");
  assert.equal(first?.gone, false);
  assert.equal(
    first?.href,
    `/sweeps/${sampleSweepId}/setups/${sampleSetupIds.steady}/item?id=engaged%2Fconversation%2Fwedding-costs&repeat=1`
  );
  // An opener has one reply, so no exchange is named.
  assert.equal(rewrite?.person, "engaged");
  assert.equal(rewrite?.source, "Your rewrite");
  assert.equal(rewrite?.rubric, "0.75");
  // A compare pair names both setups.
  assert.ok(compare?.from.includes(" over "));
  assert.equal(compare?.source, "Saved in compare");
});

test("a mark whose report is gone still has a row, marked as gone", () => {
  const rows = markRows(parseMarks(sampleMarksText()), {
    axes: () => ({}),
    report: () => undefined,
  });
  assert.ok(rows.every((row) => row.gone));
  assert.equal(rows[0]?.from, sampleSetupIds.steady);
  assert.equal(rows[0]?.rubric, "—");
});
