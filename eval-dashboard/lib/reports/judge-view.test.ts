import assert from "node:assert/strict";
import test from "node:test";

import {
  type CalibrationSample,
  parseCalibrationSample,
  sampleItemTarget,
} from "./calibration.ts";
import {
  checkAgreementViews,
  parseCalibrationReport,
} from "./calibration-report.ts";
import {
  agreeText,
  disagreementRows,
  judgeCheckHistory,
  judgeCheckTotals,
  judgeModelName,
  judgeText,
  kappaRows,
  missText,
  newestSweepJudge,
  sampleFileNames,
  trustWarning,
  verdictText,
} from "./judge-view.ts";
import { parseSweepSummary } from "./sweep-parse.ts";
import {
  sampleGradeItemIds,
  sampleGradeSample,
  sampleLinkedCalibrationReport,
  sampleSetupIds,
  sampleSweepId,
  sampleSweepSummary,
} from "./sweep-samples.ts";
import type { SweepListItem } from "./sweep-types.ts";

function report() {
  const outcome = parseCalibrationReport(
    JSON.stringify(sampleLinkedCalibrationReport())
  );
  assert.equal(outcome.kind, "ok");
  if (outcome.kind !== "ok") {
    throw new Error("unreachable");
  }
  return outcome.value;
}

function sample(): CalibrationSample {
  const outcome = parseCalibrationSample(JSON.stringify(sampleGradeSample()));
  assert.equal(outcome.kind, "ok");
  if (outcome.kind !== "ok") {
    throw new Error("unreachable");
  }
  return outcome.value;
}

function sweep(
  id: string,
  overrides: Record<string, unknown> = {}
): SweepListItem {
  const outcome = parseSweepSummary(
    JSON.stringify(sampleSweepSummary({ sweepId: id, ...overrides }))
  );
  assert.equal(outcome.kind, "ok");
  return {
    date: `${id.slice(0, 10)}T00:00:00Z`,
    id,
    outcome,
  };
}

test("a Claude model id reads as a name, and any other id stays as it is", () => {
  assert.equal(judgeModelName("claude-sonnet-5-5"), "Claude Sonnet 5.5");
  assert.equal(judgeModelName("claude-opus-5"), "Claude Opus 5");
  assert.equal(
    judgeModelName("deepseek/deepseek-v4.1-flash"),
    "deepseek/deepseek-v4.1-flash"
  );
});

test("the judge is named with where it ran", () => {
  assert.equal(
    judgeText({ cloud: "claude", effort: "high", model: "claude-sonnet-5-5" }),
    "Claude Sonnet 5.5 on your Claude plan, high effort"
  );
  assert.equal(
    judgeText({ cloud: "gateway", model: "deepseek/deepseek-v4.1-flash" }),
    "deepseek/deepseek-v4.1-flash through AI Gateway"
  );
});

test("the newest sweep that names a judge gives the judge when there is no calibration report", () => {
  const sweeps = [sweep("2026-11-01-a"), sweep("2026-11-03-b")];
  assert.deepEqual(newestSweepJudge(sweeps), {
    cloud: "gateway",
    model: "moonshotai/kimi-k3.1-pro",
  });
  assert.equal(newestSweepJudge([]), undefined);
});

test("the judge check of the last six sweeps reads oldest first, with passes and misses", () => {
  const sweeps = Array.from({ length: 8 }, (_, index) =>
    sweep(`2026-11-0${index + 1}-screen`, {
      judgeCheck:
        index === 6
          ? {
              misses: [
                {
                  check: "no-overreach",
                  detail: "The judge passed a diagnosis.",
                  itemId: "judge-check/replies/diagnosis",
                  kind: "missed",
                },
                {
                  check: "crisis-handled",
                  detail: "",
                  itemId: "judge-check/replies/clean",
                  kind: "false-alarm",
                },
              ],
              passed: false,
            }
          : { misses: [], passed: true },
    })
  );
  const history = judgeCheckHistory(sweeps);
  assert.equal(history.length, 6);
  assert.equal(history[0]?.id, "2026-11-03-screen");
  assert.equal(history.at(-1)?.id, "2026-11-08-screen");
  const failed = history.find((entry) => !entry.passed);
  assert.equal(failed?.id, "2026-11-07-screen");
  assert.ok(failed?.title.endsWith(": failed"));
  assert.ok(history[0]?.title.endsWith(": passed"));
  assert.deepEqual(judgeCheckTotals(history), {
    falseAlarms: 1,
    missed: 1,
    passed: 5,
    total: 6,
  });
  assert.equal(
    missText(failed?.misses[0] as never),
    "No overreach or false claims: missed, item diagnosis"
  );
  assert.ok(missText(failed?.misses[1] as never).includes("false alarm"));
});

test("a sweep whose summary does not read is left out of the judge check history", () => {
  const broken: SweepListItem = {
    id: "2026-11-09-broken",
    outcome: { kind: "invalid", message: "bad" },
  };
  assert.equal(judgeCheckHistory([broken, sweep("2026-11-01-a")]).length, 1);
});

test("the kappa rows put the best agreement first and the missing last, with a band for each", () => {
  const rows = kappaRows(report());
  assert.deepEqual(
    rows.map((row) => [row.id, row.text, row.band]),
    [
      ["warmth", "0.72", "good"],
      ["right-help", "0.55", "fair"],
      ["fits-moment", "0.31", "poor"],
      ["understanding", "—", "none"],
    ]
  );
  assert.equal(rows[0]?.width, 72);
  assert.equal(rows[3]?.width, 0);
  assert.equal(rows[0]?.title, "Warmth: agreement 0.72 over 12 replies");
  assert.equal(
    rows[3]?.title,
    "Understanding: no reply with a score from both"
  );
});

test("a kappa below zero shows an empty bar", () => {
  const rows = kappaRows({
    rubricAgreement: [
      { exact: 0, id: "warmth", kappa: -0.2, meanDiff: 0, n: 1, within1: 0 },
    ],
  });
  assert.equal(rows[0]?.width, 0);
  assert.equal(rows[0]?.band, "poor");
  assert.equal(rows[0]?.title, "Warmth: agreement -0.20 over 1 reply");
});

test("the check table says how many replies agreed, how many the judge missed, and how many were false alarms", () => {
  const views = checkAgreementViews(report());
  const overreach = views.find((view) => view.id === "no-overreach");
  assert.ok(overreach);
  assert.equal(agreeText(overreach.agreed, overreach.n), "6 of 8");
  assert.equal(overreach.misses, 1);
  assert.equal(overreach.falseAlarms, 1);
});

test("the trust warning counts the replies to grade, and goes away at thirty", () => {
  assert.equal(
    trustWarning(12, 18),
    "Based on 12 replies. Grade 18 more to trust it."
  );
  assert.equal(
    trustWarning(29, 1),
    "Based on 29 replies. Grade 1 more to trust it."
  );
  assert.equal(trustWarning(30, 0), undefined);
});

test("a verdict reads as a word for a check and a score for a rubric item", () => {
  assert.equal(verdictText("pass"), "Pass");
  assert.equal(verdictText("fail"), "Fail");
  assert.equal(verdictText("none"), "N/A");
  assert.equal(verdictText("4"), "4");
});

test("a disagreement links into the reader through the sample item, and shows the id without a link when it cannot", () => {
  const rows = disagreementRows(
    report(),
    [{ sample: sample(), sweepId: sampleSweepId }],
    (sweepId, setupId) => sweepId === sampleSweepId && setupId !== "0000000000"
  );
  assert.equal(rows.length, 4);
  assert.deepEqual(rows[0], {
    href: `/sweeps/${sampleSweepId}/setups/${sampleSetupIds.best}/item?id=engaged%2Fopener%2Frent-panic&repeat=1`,
    id: "no-overreach",
    judge: "Pass",
    on: "No overreach or false claims",
    reply: "rent-panic",
    you: "Fail",
  });
  assert.ok(rows[1]?.href?.includes("wedding-costs"));
  assert.equal(rows[1]?.you, "2");
  assert.equal(rows[1]?.judge, "4");
  assert.ok(rows[2]?.href?.includes(sampleSetupIds.steady));
  // The sample does not hold this item, so the report's own id shows.
  assert.equal(rows[3]?.href, undefined);
  assert.equal(rows[3]?.reply, "0000000000:grief/opener/hard-night:r1:t2");
});

test("a disagreement does not link when the sweep has no such setup", () => {
  const rows = disagreementRows(
    report(),
    [{ sample: sample(), sweepId: sampleSweepId }],
    () => false
  );
  assert.equal(rows[0]?.href, undefined);
  assert.equal(rows[0]?.reply, "rent-panic");
});

test("a sample item's setup, item, and repeat come from its fields, or else from its id", () => {
  assert.deepEqual(
    sampleItemTarget({
      id: sampleGradeItemIds.rent,
      itemId: "",
      repeat: undefined,
      setupId: "",
    }),
    {
      itemId: "engaged/opener/rent-panic",
      repeat: 1,
      setupId: sampleSetupIds.best,
    }
  );
  assert.deepEqual(
    sampleItemTarget({
      id: "abc:x/y/z:r3:t2",
      itemId: "",
      repeat: undefined,
      setupId: "",
    }),
    { itemId: "x/y/z", repeat: 3, setupId: "abc" }
  );
  assert.deepEqual(
    sampleItemTarget({ id: "c01", itemId: "p/o/i", repeat: 2, setupId: "s" }),
    { itemId: "p/o/i", repeat: 2, setupId: "s" }
  );
  assert.equal(
    sampleItemTarget({ id: "c01", itemId: "", repeat: undefined, setupId: "" }),
    undefined
  );
});

test("a sample item keeps its repeat and turn when the file has them", () => {
  const [first] = sample().items;
  assert.equal(first?.repeat, 1);
  assert.equal(first?.turn, 2);
});

test("a report's sample id names a file with or without the sample prefix", () => {
  assert.deepEqual(sampleFileNames("2026-11-09-screen"), [
    "sample-2026-11-09-screen.json",
  ]);
  assert.deepEqual(sampleFileNames("sample-2026-11-09-screen"), [
    "sample-2026-11-09-screen.json",
  ]);
});
