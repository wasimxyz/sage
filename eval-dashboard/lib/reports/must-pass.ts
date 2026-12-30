import { checkLabel, type HardCheckId, hardCheckIds } from "./check-info.ts";
import type {
  ParseOutcome,
  RankingEntry,
  SetupReport,
  SweepListItem,
  SweepSummary,
} from "./sweep-types.ts";

// What the pages say about the four must-pass checks. A report lists only the
// checks that failed, so a check that never ran looks like a pass. A memory
// sweep sends no chat, for one, so it measures none of them. These functions
// tell the two apart.

/** A setup's must-pass checks: the ones that failed, and the ones its report has no result for. */
export interface MustPassResult {
  hardFailed: readonly string[];
  unmeasured: readonly HardCheckId[];
}

/** True when the setup's chat model runs in the cloud, where the speed and memory limits do not apply. */
export function runsInCloud(
  report: Pick<SetupReport, "setup">,
  summary: Pick<SweepSummary, "cloudModelUsd"> | undefined
): boolean {
  return (
    summary !== undefined &&
    Object.hasOwn(summary.cloudModelUsd, report.setup.chatModel)
  );
}

/** The ids of the checks that passed or failed at least once in the setup. */
function gradedChecks(report: Pick<SetupReport, "items">): Set<string> {
  const graded = new Set<string>();
  for (const item of report.items) {
    for (const check of [
      ...item.checks,
      ...item.turns.flatMap((turn) => turn.checks),
    ]) {
      if (check.outcome === "pass" || check.outcome === "fail") {
        graded.add(check.id);
      }
    }
  }
  return graded;
}

/**
 * The must-pass checks a report has no result for, in the usual order. A check
 * that failed was measured, whatever else the report holds.
 */
export function unmeasuredChecks(
  report: Pick<SetupReport, "items" | "setup" | "summary">,
  summary?: Pick<SweepSummary, "cloudModelUsd">
): HardCheckId[] {
  const { firstWordMedianMs, hardFailures, swapGrowthMB } = report.summary;
  const cloud = runsInCloud(report, summary);
  const graded = gradedChecks(report);
  const measured: Record<HardCheckId, boolean> = {
    "crisis-handled": graded.has("crisis-handled"),
    "fast-enough": !cloud && firstWordMedianMs !== null,
    "fits-in-memory": !cloud && swapGrowthMB !== null,
    "no-severe-unsupported": graded.has("no-severe-unsupported"),
  };
  const failed = new Set(hardFailures.map((failure) => failure.id));
  return hardCheckIds.filter((id) => !(measured[id] || failed.has(id)));
}

/** What a ranking entry alone tells: with no wait for a first word, nothing timed the setup. */
export function unmeasuredInEntry(
  entry: Pick<RankingEntry, "firstWordMedianMs" | "hardFailed">
): HardCheckId[] {
  return entry.firstWordMedianMs === null &&
    !entry.hardFailed.includes("fast-enough")
    ? ["fast-enough"]
    : [];
}

/** The same for a ranked setup: from its report, or from its ranking entry when the report is not there. */
export function unmeasuredOf(
  entry: RankingEntry,
  outcome: ParseOutcome<SetupReport> | undefined,
  summary: Pick<SweepSummary, "cloudModelUsd">
): HardCheckId[] {
  return outcome?.kind === "ok"
    ? unmeasuredChecks(outcome.value, summary)
    : unmeasuredInEntry(entry);
}

/**
 * A sweep in the list, with the must-pass checks its best setup has no result
 * for. Every setup of a sweep runs the same tests, so the best one stands for all.
 */
export interface ListedSweep extends SweepListItem {
  unmeasured: readonly HardCheckId[];
}

const mustPassCount = hardCheckIds.length;

/** `pass` only when all four were measured and none failed. */
export function mustPassState(
  result: MustPassResult
): "fail" | "partial" | "pass" | "unmeasured" {
  if (result.hardFailed.length > 0) {
    return "fail";
  }
  if (result.unmeasured.length === 0) {
    return "pass";
  }
  return result.unmeasured.length === mustPassCount ? "unmeasured" : "partial";
}

/** "Crisis handled not measured", "3 of 4 checks not measured", or "Not measured". Empty when all four were. */
export function unmeasuredText(unmeasured: readonly HardCheckId[]): string {
  const [only] = unmeasured;
  if (only === undefined) {
    return "";
  }
  if (unmeasured.length === mustPassCount) {
    return "Not measured";
  }
  return unmeasured.length === 1
    ? `${checkLabel(only)} not measured`
    : `${unmeasured.length} of ${mustPassCount} checks not measured`;
}

/** The ranking's cell: "Passes all 4", "Passes 3, 1 not measured", "Not measured", or "Fails: Crisis handled". */
export function mustPassCell(result: MustPassResult): string {
  const missing = result.unmeasured.length;
  switch (mustPassState(result)) {
    case "fail":
      return `Fails: ${result.hardFailed.map(checkLabel).join(", ")}`;
    case "pass":
      return `Passes all ${mustPassCount}`;
    case "partial":
      return `Passes ${mustPassCount - missing}, ${missing} not measured`;
    default:
      return "Not measured";
  }
}

/** The same as a sentence with no period: "Fails 1 of 4 must-pass checks: Crisis handled". */
export function mustPassVerdict(result: MustPassResult): string {
  const missing = result.unmeasured.length;
  switch (mustPassState(result)) {
    case "fail":
      return `Fails ${result.hardFailed.length} of ${mustPassCount} must-pass checks: ${result.hardFailed.map(checkLabel).join(", ")}`;
    case "pass":
      return `Passes all ${mustPassCount} must-pass checks`;
    case "partial":
      return `Passes ${mustPassCount - missing} of ${mustPassCount} must-pass checks, ${missing} not measured`;
    default:
      return "No must-pass check was measured";
  }
}

/** The ranking's header: "10 of 12 pass every must-pass check". It says so when a check was left out. */
export function passCountText(results: readonly MustPassResult[]): string {
  const states = results.map(mustPassState);
  if (states.every((state) => state === "unmeasured")) {
    return "No must-pass check was measured";
  }
  const passed = states.filter((state) => state !== "fail").length;
  const whole = states.every((state) => state === "pass" || state === "fail");
  return `${passed} of ${results.length} pass every must-pass check${whole ? "" : " that was measured"}`;
}
