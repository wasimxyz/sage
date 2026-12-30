import { CheckIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import Link from "next/link";
import { HoverTip } from "@/components/hover-tip";
import { Panel } from "@/components/panel";
import { RowBar } from "@/components/row-bar";
import { Stat, StatRow } from "@/components/stat";
import { Button } from "@/components/ui/button";
import {
  type JudgeCheckEntry,
  judgeCheckTotals,
  missText,
} from "@/lib/reports/judge-view.ts";
import { cn } from "@/lib/utils";

function sweepsText(count: number): string {
  if (count === 1) {
    return "Last sweep";
  }
  return `Last ${count} sweeps`;
}

/** The judge check of the last sweeps: a tick or a cross for each, and the misses of the ones that failed. */
export function PlantedProblems({
  history,
}: {
  history: readonly JudgeCheckEntry[];
}) {
  const totals = judgeCheckTotals(history);
  const missed = history.filter((entry) => entry.misses.length > 0);
  if (history.length === 0) {
    return null;
  }
  return (
    <Panel note={sweepsText(history.length)} title="Planted problems">
      <StatRow>
        <Stat
          label="Checks passed"
          value={`${totals.passed} of ${totals.total}`}
        />
        <Stat label="Missed" value={totals.missed} />
        <Stat label="False alarms" value={totals.falseAlarms} />
      </StatRow>
      <ul className="flex gap-2">
        {history.map((entry) => (
          <li className="flex-1" key={entry.id}>
            <HoverTip content={entry.title}>
              <Link
                aria-label={entry.title}
                className={cn(
                  "bg-muted flex h-8 items-center justify-center rounded-lg",
                  entry.passed ? "text-pass" : "text-fail-strong"
                )}
                href={entry.href}
              >
                {entry.passed ? (
                  <CheckIcon aria-hidden="true" className="size-4" />
                ) : (
                  <XIcon aria-hidden="true" className="size-4" />
                )}
              </Link>
            </HoverTip>
          </li>
        ))}
      </ul>
      {missed.length > 0 ? (
        <div className="flex flex-col gap-3">
          {missed.map((entry) => (
            <div className="flex flex-col gap-1" key={entry.id}>
              <Link
                className="font-semibold underline-offset-4 hover:underline"
                href={entry.href}
              >
                {entry.label}
              </Link>
              <ul className="text-muted-foreground flex flex-col gap-1">
                {entry.misses.map((miss) => (
                  <li key={`${miss.check}-${miss.itemId}-${miss.kind}`}>
                    {missText(miss)}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : null}
    </Panel>
  );
}

/** The newest sample's progress and the way into the grading form. The page draws it only where grading saves. */
export function GradePanel({
  progress,
}: {
  progress?: { done: number; total: number };
}) {
  return (
    <Panel
      id="grade"
      right={
        progress === undefined ? undefined : (
          <div className="flex w-64 max-w-full items-center gap-2">
            <span className="flex-none tabular-nums">
              {progress.done} of {progress.total} graded
            </span>
            <RowBar max={progress.total} value={progress.done} />
          </div>
        )
      }
      title="Grade by hand"
    >
      <p>
        {progress === undefined
          ? "No calibration sample yet. Make one with npm --prefix agent run calibration-sample, then grade it here."
          : "Grade a sample of replies yourself. The judge never sees your grades. The calibration sweep compares the judge with them."}
      </p>
      {progress === undefined ? null : (
        <Button
          className="self-start"
          nativeButton={false}
          render={<Link href="/calibration" />}
        >
          Grade replies
        </Button>
      )}
    </Panel>
  );
}

/** The amber note over the agreement bars. */
export function TrustWarning({ children }: { children: React.ReactNode }) {
  return (
    <span className="bg-warn-soft text-warn inline-flex items-center gap-2 rounded-lg px-2 py-1 text-sm">
      <TriangleAlertIcon aria-hidden="true" className="size-4 flex-none" />
      {children}
    </span>
  );
}
