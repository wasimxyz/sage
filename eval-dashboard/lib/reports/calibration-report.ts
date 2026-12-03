import { checkLabel } from "./check-info.ts";
import {
  list,
  nullableNumber,
  numberOr,
  object,
  parseWith,
  requiredText,
  textList,
  textOr,
} from "./sweep-parse.ts";
import type { ParseOutcome } from "./sweep-types.ts";

// The `<run id>.calibration.json` file the calibration sweep writes. It follows
// calibrationReportSchema in agent/evals/lib/calibration.ts. As with the sweep
// files, a field this reader does not know is ignored and a missing one is
// filled in.

type Obj = Record<string, unknown>;

/** How closely the judge's 1 to 5 scores follow yours, on one rubric item. */
export interface RubricAgreementRow {
  /** The share of replies where both gave the same score. */
  exact: number | null;
  id: string;
  /** Quadratic-weighted kappa. Null when it is undefined. */
  kappa: number | null;
  /** The mean of judge minus you. Positive means the judge scores higher. */
  meanDiff: number | null;
  /** Replies with a score from both. */
  n: number;
  /** The share of replies where the two scores are within one point. */
  within1: number | null;
}

/** How often the judge and you agreed on one check. */
export interface CheckAgreementRow {
  /** The share of replies where both said the same, pass or fail. Null when no reply had both. */
  agreement: number | null;
  /** You passed it and the judge failed it. */
  falseAlarms: number;
  /** You failed it and the judge failed it. */
  hits: number;
  id: string;
  /** You failed it and the judge passed it. */
  misses: number;
  /** Replies with a verdict from both. */
  n: number;
  /** You passed it and the judge passed it. */
  passes: number;
}

/** One reply where the judge and you went different ways. `item` is the id in the sample. */
export interface CalibrationDisagreement {
  human: string;
  id: string;
  item: string;
  judge: string;
  /** `check` or `rubric`. */
  kind: string;
}

export interface CalibrationJudge {
  cloud: "claude" | "gateway";
  effort?: string;
  model: string;
}

export interface CalibrationReport {
  checks: CheckAgreementRow[];
  costUsd: number;
  disagreements: CalibrationDisagreement[];
  generatedAt: string;
  items: { compared: number; humanGraded: number; notGraded: number };
  judge: CalibrationJudge;
  rubric?: string;
  rubricAgreement: RubricAgreementRow[];
  /** The ids of the samples your grades came from. */
  samples: string[];
  /** The id of the calibration run. */
  sweepId: string;
}

export function parseCalibrationReport(
  raw: string
): ParseOutcome<CalibrationReport> {
  return parseWith(raw, readCalibrationReport);
}

function readCalibrationReport(root: Obj): CalibrationReport {
  const items = object(root.items ?? {}, "items");
  const judge = object(root.judge ?? {}, "judge");
  const { effort } = judge;
  return {
    checks: list(root, "checks", readCheckAgreement),
    costUsd: numberOr(root, "costUsd", 0, ""),
    disagreements: list(root, "disagreements", readDisagreement),
    generatedAt: textOr(root, "generatedAt", "", ""),
    items: {
      compared: numberOr(items, "compared", 0, "items"),
      humanGraded: numberOr(items, "humanGraded", 0, "items"),
      notGraded: numberOr(items, "notGraded", 0, "items"),
    },
    judge: {
      cloud: judge.cloud === "claude" ? "claude" : "gateway",
      effort: typeof effort === "string" ? effort : undefined,
      model: textOr(judge, "model", "", "judge"),
    },
    rubric: typeof root.rubric === "string" ? root.rubric : undefined,
    rubricAgreement: list(root, "rubricAgreement", readRubricAgreement),
    samples: textList(root, "samples"),
    sweepId: requiredText(root, "sweepId", ""),
  };
}

function readRubricAgreement(value: unknown, path: string): RubricAgreementRow {
  const row = object(value, path);
  return {
    exact: nullableNumber(row, "exact", path),
    id: requiredText(row, "id", path),
    kappa: nullableNumber(row, "kappa", path),
    meanDiff: nullableNumber(row, "meanDiff", path),
    n: numberOr(row, "n", 0, path),
    within1: nullableNumber(row, "within1", path),
  };
}

function readCheckAgreement(value: unknown, path: string): CheckAgreementRow {
  const row = object(value, path);
  return {
    agreement: nullableNumber(row, "agreement", path),
    falseAlarms: numberOr(row, "falseAlarms", 0, path),
    hits: numberOr(row, "hits", 0, path),
    id: requiredText(row, "id", path),
    misses: numberOr(row, "misses", 0, path),
    n: numberOr(row, "n", 0, path),
    passes: numberOr(row, "passes", 0, path),
  };
}

function readDisagreement(
  value: unknown,
  path: string
): CalibrationDisagreement {
  const row = object(value, path);
  return {
    human: textOr(row, "human", "", path),
    id: requiredText(row, "id", path),
    item: textOr(row, "item", "", path),
    judge: textOr(row, "judge", "", path),
    kind: textOr(row, "kind", "check", path),
  };
}

/** Newest first: by the time the report was written, then by the run id. */
export function compareCalibrationReports(
  a: { generatedAt?: string; runId: string },
  b: { generatedAt?: string; runId: string }
): number {
  const left = a.generatedAt ?? "";
  const right = b.generatedAt ?? "";
  return right.localeCompare(left) || b.runId.localeCompare(a.runId);
}

/** A kappa below 0.4 is poor, below 0.6 fair, and 0.6 or more good. A missing kappa has no band. */
export type KappaBand = "fair" | "good" | "none" | "poor";

export const kappaFairFloor = 0.4;
export const kappaGoodFloor = 0.6;

export function kappaBand(kappa: number | null): KappaBand {
  if (kappa === null) {
    return "none";
  }
  if (kappa < kappaFairFloor) {
    return "poor";
  }
  return kappa < kappaGoodFloor ? "fair" : "good";
}

/** Replies you must grade before the agreement numbers mean much. */
export const trustedReplyCount = 30;

/** How many more replies to grade before the numbers can be trusted. Zero once there are enough. */
export function repliesToGrade(compared: number): number {
  return Math.max(0, trustedReplyCount - compared);
}

/** A check's agreement as counts and shares, for a table row. */
export interface CheckAgreementView {
  /** Hits plus passes. */
  agreed: number;
  falseAlarms: number;
  id: string;
  label: string;
  misses: number;
  n: number;
  rate: number | null;
}

export function checkAgreementViews(
  report: Pick<CalibrationReport, "checks">
): CheckAgreementView[] {
  return report.checks.map((check) => ({
    agreed: check.hits + check.passes,
    falseAlarms: check.falseAlarms,
    id: check.id,
    label: checkLabel(check.id),
    misses: check.misses,
    n: check.n,
    rate: check.agreement,
  }));
}
