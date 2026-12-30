import { CircleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { checkLabel } from "@/lib/reports/check-info.ts";
import { formatHours, formatUsd } from "@/lib/reports/format.ts";
import type {
  JudgeCheckMiss,
  SweepSummary,
} from "@/lib/reports/sweep-types.ts";

/**
 * What a sweep took, for a header's line of facts: its run time, its cost, and
 * whether the judge check passed. `named` says that the numbers are the
 * sweep's, on a page about one or two of its setups.
 */
export function sweepFacts(
  summary: Pick<SweepSummary, "actual" | "estimate" | "judgeCheckPassed">,
  { named = false }: { named?: boolean } = {}
): ReactNode[] {
  const { actual, estimate, judgeCheckPassed } = summary;
  const time = formatHours(actual.hours ?? estimate.hours);
  const cost = formatUsd(actual.costUsd ?? estimate.costUsd);
  const about = (estimated: boolean) => (estimated ? " estimated" : "");
  return [
    `${named ? "sweep took " : ""}${time}${about(actual.hours === null)}`,
    `${named ? "sweep cost " : ""}${cost}${about(actual.costUsd === null)}`,
    judgeCheckPassed ? (
      "judge check passed"
    ) : (
      <span className="text-fail-strong" key="judge">
        judge check failed
      </span>
    ),
  ];
}

/** What the judge got wrong before the sweep. Nothing when the check passed. */
export function JudgeCheckMisses({
  misses,
  passed,
}: {
  misses: readonly JudgeCheckMiss[];
  passed: boolean;
}) {
  if (passed) {
    return null;
  }
  return (
    <Alert
      className="border-fail-line bg-fail-panel text-fail-strong"
      variant="destructive"
    >
      <CircleAlertIcon aria-hidden="true" />
      <AlertTitle>The judge check did not pass</AlertTitle>
      <AlertDescription className="text-fail-strong">
        {misses.length === 0 ? (
          "The summary lists no misses."
        ) : (
          <ul className="flex flex-col gap-1">
            {misses.map((miss) => (
              <li key={`${miss.itemId}-${miss.check}`}>
                <span className="font-mono">{miss.itemId}</span> ·{" "}
                {miss.kind === "false-alarm" ? "false alarm" : "missed"} ·{" "}
                {checkLabel(miss.check)}
                {miss.detail.length > 0 ? `. ${miss.detail}` : ""}
              </li>
            ))}
          </ul>
        )}
      </AlertDescription>
    </Alert>
  );
}
