import { TriangleAlertIcon } from "lucide-react";
import Link from "next/link";
import { CrossIcon, TickIcon } from "@/components/hard-check-icons";
import { HoverTip } from "@/components/hover-tip";
import { Panel } from "@/components/panel";
import { Button } from "@/components/ui/button";
import {
  type JudgeCheckEntry,
  judgeCheckTotals,
  missText,
} from "@/lib/reports/judge-view.ts";
import { cn } from "@/lib/utils";

const plantedTip =
  "Before every sweep, the judge grades replies with known problems and replies with none. If it misses a problem or flags a clean reply, the sweep stops before it uses any time.";

function Figure({
  children,
  label,
}: {
  children: React.ReactNode;
  label: string;
}) {
  return (
    <div>
      <div className="text-faint text-xs">{label}</div>
      <div className="text-[28px] leading-tight font-medium tabular-nums">
        {children}
      </div>
    </div>
  );
}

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
  return (
    <Panel
      className="flex flex-[1_1_340px] flex-col gap-3"
      tip={{ content: plantedTip, label: "About the judge check" }}
      title="Planted problems"
    >
      {history.length === 0 ? (
        <p className="text-muted-foreground text-[13px]">
          No sweep has run yet. Every sweep starts with the judge check, and its
          result shows here.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-x-7 gap-y-3">
            <Figure label="Checks passed">
              {totals.passed}{" "}
              <span className="text-muted-foreground text-sm font-normal">
                of {totals.total}
              </span>
            </Figure>
            <Figure label="Missed">{totals.missed}</Figure>
            <Figure label="False alarms">{totals.falseAlarms}</Figure>
          </div>
          <div className="text-muted-foreground text-xs">
            {sweepsText(history.length)}
          </div>
          <ul className="flex gap-1.5">
            {history.map((entry) => (
              <li className="flex-1" key={entry.id}>
                <HoverTip content={entry.title}>
                  <Link
                    aria-label={entry.title}
                    className={cn(
                      "flex h-[26px] items-center justify-center rounded-[5px]",
                      entry.passed
                        ? "bg-pass-soft text-pass"
                        : "bg-fail-soft text-fail"
                    )}
                    href={entry.href}
                  >
                    {entry.passed ? <TickIcon /> : <CrossIcon />}
                  </Link>
                </HoverTip>
              </li>
            ))}
          </ul>
          {missed.length > 0 ? (
            <div className="flex flex-col gap-2 text-[13px]">
              {missed.map((entry) => (
                <div key={entry.id}>
                  <Link
                    className="hover:text-ring font-semibold"
                    href={entry.href}
                  >
                    {entry.label}
                  </Link>
                  <ul className="text-muted-foreground mt-0.5 flex flex-col gap-0.5">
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
        </>
      )}
    </Panel>
  );
}

const gradeTip =
  "Grade a sample of replies yourself. The judge never sees your grades. They only measure how far to trust it. Answers save as you go.";

/** The newest sample's progress and the way into the grading form. The form saves only under make eval-dashboard-dev. */
export function GradePanel({
  canGrade,
  progress,
}: {
  canGrade: boolean;
  progress?: { done: number; total: number };
}) {
  const share =
    progress === undefined || progress.total === 0
      ? 0
      : progress.done / progress.total;
  return (
    <Panel
      id="grade"
      right={
        progress === undefined ? undefined : (
          <div className="text-muted-foreground flex items-center gap-2.5 text-[13px]">
            <span className="tabular-nums">
              {progress.done} of {progress.total} graded
            </span>
            <span
              aria-hidden="true"
              className="bg-muted block h-2 w-[140px] overflow-hidden rounded-full"
            >
              <span
                className="bg-primary block h-full rounded-full"
                style={{ width: `${share * 100}%` }}
              />
            </span>
          </div>
        )
      }
      tip={{ content: gradeTip, label: "About grading" }}
      title="Grade by hand"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-muted-foreground max-w-[60ch] text-[13px]">
          {progress === undefined
            ? "No calibration sample yet. Make one with npm --prefix agent run calibration-sample, then grade it here."
            : "Grade a sample of replies yourself. The judge check and the agreement check compare the judge with these grades."}
        </p>
        {canGrade && progress !== undefined ? (
          <Button
            className="h-10 px-4 text-[13px] font-semibold"
            nativeButton={false}
            render={<Link href="/calibration" />}
            size="lg"
          >
            Grade replies
          </Button>
        ) : null}
        {canGrade ? null : (
          <p className="text-muted-foreground text-[13px]">
            Grading works under make eval-dashboard-dev.
          </p>
        )}
      </div>
    </Panel>
  );
}

/** The amber note over the agreement bars. */
export function TrustWarning({ children }: { children: React.ReactNode }) {
  return (
    <span className="bg-warn-soft text-warn inline-flex items-center gap-1.5 rounded-md px-2 py-[3px] text-xs">
      <TriangleAlertIcon aria-hidden="true" className="size-3.5" />
      {children}
    </span>
  );
}
