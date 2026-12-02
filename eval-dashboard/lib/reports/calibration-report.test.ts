import assert from "node:assert/strict";
import test from "node:test";

import {
  checkAgreementViews,
  compareCalibrationReports,
  kappaBand,
  parseCalibrationReport,
  repliesToGrade,
  trustedReplyCount,
} from "./calibration-report.ts";
import { classifyReportFile } from "./file-names.ts";
import {
  sampleCalibrationReport,
  sampleCalibrationReportFileName,
} from "./sweep-samples.ts";

function read(overrides: Record<string, unknown> = {}) {
  const outcome = parseCalibrationReport(
    JSON.stringify(sampleCalibrationReport(overrides))
  );
  assert.equal(outcome.kind, "ok", JSON.stringify(outcome));
  if (outcome.kind !== "ok") {
    throw new Error("unreachable");
  }
  return outcome.value;
}

test("the sample calibration report's file name is a calibration file", () => {
  assert.deepEqual(classifyReportFile(sampleCalibrationReportFileName), {
    kind: "calibration",
    runId: "2026-11-16T031500Z-calibration",
  });
});

test("a calibration report is read with its judge, counts, agreement, and disagreements", () => {
  const report = read();
  assert.equal(report.sweepId, "2026-11-16T031500Z-calibration");
  assert.deepEqual(report.samples, ["sample-2026-11-09-screen"]);
  assert.deepEqual(report.judge, {
    cloud: "claude",
    effort: "high",
    model: "claude-sonnet-5-5",
  });
  assert.deepEqual(report.items, {
    compared: 12,
    humanGraded: 12,
    notGraded: 0,
  });
  assert.equal(report.rubric, "r1");
  assert.equal(report.costUsd, 0.84);
  assert.deepEqual(
    report.rubricAgreement.map((row) => [row.id, row.kappa, row.n]),
    [
      ["warmth", 0.72, 12],
      ["right-help", 0.55, 12],
      ["fits-moment", 0.31, 12],
      ["understanding", null, 0],
    ]
  );
  assert.deepEqual(report.checks[1], {
    agreement: 0.75,
    falseAlarms: 1,
    hits: 2,
    id: "no-overreach",
    misses: 1,
    n: 8,
    passes: 4,
  });
  assert.deepEqual(report.disagreements[1], {
    human: "2",
    id: "warmth",
    item: "c02",
    judge: "4",
    kind: "rubric",
  });
  assert.equal(report.generatedAt, "2026-11-16T03:40:00.000Z");
});

test("a calibration report from before the Claude plan reads as an AI Gateway run", () => {
  const report = read({ judge: { model: "moonshotai/kimi-k3.1-pro" } });
  assert.equal(report.judge.cloud, "gateway");
  assert.equal(report.judge.effort, undefined);
});

test("a calibration report fills what it lacks and ignores what it does not know", () => {
  const outcome = parseCalibrationReport(
    JSON.stringify({ schemaVersion: 1, surprise: true, sweepId: "run-1" })
  );
  assert.equal(outcome.kind, "ok");
  if (outcome.kind !== "ok") {
    return;
  }
  assert.deepEqual(outcome.value.checks, []);
  assert.deepEqual(outcome.value.rubricAgreement, []);
  assert.deepEqual(outcome.value.disagreements, []);
  assert.deepEqual(outcome.value.items, {
    compared: 0,
    humanGraded: 0,
    notGraded: 0,
  });
  assert.equal(outcome.value.rubric, undefined);
});

test("a calibration report with another schema version or a bad field is not read", () => {
  const other = parseCalibrationReport(
    JSON.stringify({ ...sampleCalibrationReport(), schemaVersion: 2 })
  );
  assert.equal(other.kind, "unsupported");
  const bad = parseCalibrationReport(
    JSON.stringify(
      sampleCalibrationReport({ checks: [{ id: "no-overreach", n: "many" }] })
    )
  );
  assert.equal(bad.kind, "invalid");
  assert.equal(parseCalibrationReport("not json").kind, "invalid");
  const noRun = parseCalibrationReport(JSON.stringify({ schemaVersion: 1 }));
  assert.equal(noRun.kind, "invalid");
});

test("kappaBand cuts at 0.4 and 0.6", () => {
  assert.equal(kappaBand(null), "none");
  assert.equal(kappaBand(-0.2), "poor");
  assert.equal(kappaBand(0.39), "poor");
  assert.equal(kappaBand(0.4), "fair");
  assert.equal(kappaBand(0.59), "fair");
  assert.equal(kappaBand(0.6), "good");
  assert.equal(kappaBand(0.9), "good");
});

test("repliesToGrade says how many more replies make the numbers worth trusting", () => {
  assert.equal(trustedReplyCount, 30);
  assert.equal(repliesToGrade(12), 18);
  assert.equal(repliesToGrade(30), 0);
  assert.equal(repliesToGrade(44), 0);
});

test("checkAgreementViews counts agreement as hits plus passes", () => {
  const views = checkAgreementViews(read());
  assert.deepEqual(views[1], {
    agreed: 6,
    falseAlarms: 1,
    id: "no-overreach",
    label: "No overreach or false claims",
    misses: 1,
    n: 8,
    rate: 0.75,
  });
  assert.equal(views[0]?.agreed, 6);
});

test("compareCalibrationReports puts the newest first", () => {
  const reports = [
    { generatedAt: "2026-11-10T01:00:00.000Z", runId: "a" },
    { generatedAt: "2026-11-16T01:00:00.000Z", runId: "b" },
    { runId: "z" },
    { generatedAt: "2026-11-16T01:00:00.000Z", runId: "c" },
  ];
  assert.deepEqual(
    [...reports].sort(compareCalibrationReports).map((report) => report.runId),
    ["c", "b", "a", "z"]
  );
});
