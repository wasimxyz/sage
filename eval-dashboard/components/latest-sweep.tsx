import Link from "next/link";
import { Panel } from "@/components/panel";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { formatHours, formatRate, formatScore } from "@/lib/reports/format.ts";
import { sweepHeadline, topSetupParts } from "@/lib/reports/overview-view.ts";
import type { SweepListItem } from "@/lib/reports/sweep-types.ts";
import { sweepHref } from "@/lib/reports/sweep-view.ts";

function Stat({
  children,
  label,
}: {
  children: React.ReactNode;
  label: string;
}) {
  return (
    <div>
      <div className="text-faint text-xs">{label}</div>
      <div className="text-[26px] leading-tight font-medium tabular-nums">
        {children}
      </div>
    </div>
  );
}

/** The newest sweep that the filters leave: its best setup, the hard checks it passed, and a link to its ranking. */
export function LatestSweep({
  item,
  label,
}: {
  item: SweepListItem;
  label: string;
}) {
  const { outcome } = item;
  if (outcome.kind !== "ok") {
    return (
      <Card aria-label="Latest sweep" className="gap-0 px-6 py-5" role="region">
        <div className="text-muted-foreground text-[13px]">Latest sweep</div>
        <Link
          className="hover:text-ring mt-0.5 block text-[22px] font-semibold tracking-[-0.01em]"
          href={sweepHref(item.id)}
        >
          {label}
        </Link>
        <p className="text-fail-strong mt-1 text-[13px]">
          {outcome.kind === "unsupported"
            ? "Unsupported report. "
            : "Could not read this sweep. "}
          {outcome.message}
        </p>
      </Card>
    );
  }
  const headline = sweepHeadline(outcome.value);
  const best = topSetupParts(item);
  let timeText = `${headline.setups} ${headline.setups === 1 ? "setup" : "setups"}`;
  if (headline.hours !== null) {
    timeText += headline.hoursEstimated
      ? `, estimated ${formatHours(headline.hours)}`
      : `, finished in ${formatHours(headline.hours)}`;
  }
  return (
    <Card
      aria-label="Latest sweep"
      className="flex flex-row flex-wrap items-center gap-x-10 gap-y-5 px-6 py-5"
      role="region"
    >
      <div className="min-w-0 flex-[1_1_280px]">
        <div className="text-muted-foreground text-[13px]">Latest sweep</div>
        <Link
          className="hover:text-ring mt-0.5 block text-[22px] font-semibold tracking-[-0.01em]"
          href={sweepHref(item.id)}
        >
          {label}
        </Link>
        <div className="text-muted-foreground mt-0.5 text-[13px]">
          {timeText}
        </div>
      </div>
      <div className="min-w-0 flex-[1_1_220px]">
        <div className="text-muted-foreground text-[13px]">Best setup</div>
        {best === undefined ? (
          <div className="text-muted-foreground mt-0.5">No setups ranked</div>
        ) : (
          <>
            <div className="mt-0.5 font-semibold">{best.name}</div>
            {best.detail.length > 0 ? (
              <div className="text-muted-foreground text-[13px]">
                {best.detail}
              </div>
            ) : null}
          </>
        )}
      </div>
      <div className="flex flex-wrap gap-8">
        <Stat label="Pass every hard check">
          {headline.passedHard}{" "}
          <span className="text-muted-foreground text-[15px]">
            of {headline.setups}
          </span>
        </Stat>
        <Stat label="Best counted failures">
          {headline.bestCounted === null
            ? "—"
            : formatRate(headline.bestCounted)}
        </Stat>
        <Stat label="Best rubric mean">{formatScore(headline.bestRubric)}</Stat>
      </div>
      <Button
        className="h-10 px-4 font-semibold"
        nativeButton={false}
        render={<Link href={sweepHref(item.id)} />}
        size="lg"
      >
        Open ranking
      </Button>
    </Card>
  );
}

/** What the latest-sweep area says when the filters leave no sweep. */
export function NoSweeps() {
  return (
    <Panel title="Latest sweep">
      <p className="text-muted-foreground text-[13px]">
        No sweep matches these filters. Pick another sweep file or date range.
      </p>
    </Panel>
  );
}
