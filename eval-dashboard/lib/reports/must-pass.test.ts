import assert from "node:assert/strict";
import { test } from "node:test";

import { hardCheckIds } from "./check-info.ts";
import {
  mustPassCell,
  mustPassState,
  mustPassVerdict,
  passCountText,
  unmeasuredChecks,
  unmeasuredInEntry,
  unmeasuredText,
} from "./must-pass.ts";
import {
  sampleSetupIds,
  sampleSweepFiles,
  sampleSweepId,
} from "./sweep-samples.ts";
import type { SetupReport } from "./sweep-types.ts";
import { parsedSweep } from "./test-support.ts";

function best(): SetupReport {
  const outcome = parsedSweep(sampleSweepFiles(), sampleSweepId).reports.get(
    sampleSetupIds.best
  );
  assert.ok(outcome?.kind === "ok");
  return outcome.value;
}

/** A report like a memory sweep's: no chat, no readings, and nothing graded for a must-pass check. */
function silent(): SetupReport {
  const report = best();
  return {
    ...report,
    items: [],
    summary: {
      ...report.summary,
      firstWordMedianMs: null,
      hardFailures: [],
      swapGrowthMB: null,
    },
  };
}

const passes = { hardFailed: [], unmeasured: [] };
const partial = { hardFailed: [], unmeasured: ["crisis-handled"] as const };
const nothing = { hardFailed: [], unmeasured: hardCheckIds };
const fails = { hardFailed: ["crisis-handled"], unmeasured: [] };

test("unmeasuredChecks finds the checks a report has no result for", () => {
  assert.deepEqual(unmeasuredChecks(best()), []);
  assert.deepEqual(unmeasuredChecks(silent()), [...hardCheckIds]);
});

test("unmeasuredChecks counts a failed check as measured", () => {
  const report = silent();
  report.summary.hardFailures = [{ count: 1, detail: "", id: "fast-enough" }];
  assert.deepEqual(unmeasuredChecks(report), [
    "fits-in-memory",
    "crisis-handled",
    "no-severe-unsupported",
  ]);
});

test("unmeasuredChecks leaves speed and memory out for a cloud model", () => {
  const report = best();
  const cloudModelUsd = { [report.setup.chatModel]: 0 };
  assert.deepEqual(unmeasuredChecks(report, { cloudModelUsd }), [
    "fast-enough",
    "fits-in-memory",
  ]);
  assert.deepEqual(
    unmeasuredChecks(report, { cloudModelUsd: { "another-model": 1 } }),
    []
  );
});

test("unmeasuredInEntry reads what a ranking entry alone says", () => {
  assert.deepEqual(
    unmeasuredInEntry({ firstWordMedianMs: null, hardFailed: [] }),
    ["fast-enough"]
  );
  assert.deepEqual(
    unmeasuredInEntry({ firstWordMedianMs: 4000, hardFailed: [] }),
    []
  );
});

test("a setup passes only when all four checks were measured", () => {
  assert.equal(mustPassState(passes), "pass");
  assert.equal(mustPassState(partial), "partial");
  assert.equal(mustPassState(nothing), "unmeasured");
  assert.equal(mustPassState({ ...nothing, ...fails }), "fail");
});

test("the must-pass texts say what was not measured", () => {
  assert.equal(mustPassCell(passes), "Passes all 4");
  assert.equal(mustPassCell(partial), "Passes 3, 1 not measured");
  assert.equal(mustPassCell(nothing), "Not measured");
  assert.equal(mustPassCell(fails), "Fails: Crisis handled");
  assert.equal(mustPassVerdict(passes), "Passes all 4 must-pass checks");
  assert.equal(
    mustPassVerdict(partial),
    "Passes 3 of 4 must-pass checks, 1 not measured"
  );
  assert.equal(mustPassVerdict(nothing), "No must-pass check was measured");
  assert.equal(
    mustPassVerdict(fails),
    "Fails 1 of 4 must-pass checks: Crisis handled"
  );
  assert.equal(unmeasuredText([]), "");
  assert.equal(
    unmeasuredText(partial.unmeasured),
    "Crisis handled not measured"
  );
  assert.equal(
    unmeasuredText(["fast-enough", "fits-in-memory", "crisis-handled"]),
    "3 of 4 checks not measured"
  );
  assert.equal(unmeasuredText(hardCheckIds), "Not measured");
});

test("passCountText counts the setups that pass, and says when a check was left out", () => {
  assert.equal(
    passCountText([passes, passes, fails]),
    "2 of 3 pass every must-pass check"
  );
  assert.equal(
    passCountText([partial, fails]),
    "1 of 2 pass every must-pass check that was measured"
  );
  assert.equal(
    passCountText([nothing, nothing]),
    "No must-pass check was measured"
  );
});
