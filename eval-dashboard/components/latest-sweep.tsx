import Link from "next/link";
import { Panel } from "@/components/panel";
import { Stat, StatRow } from "@/components/stat";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  formatHours,
  formatPerItem,
  formatScore,
} from "@/lib/reports/format.ts";
import { type ListedSweep, unmeasuredText } from "@/lib/reports/must-pass.ts";
import {
  passedText,
  sweepHeadline,
  topSetupParts,
} from "@/lib/reports/overview-view.ts";
import { sweepHref } from "@/lib/reports/sweep-view.ts";

function SweepLink({ href, label }: { href: string; label: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <h2 className="text-muted-foreground text-sm font-normal">
        Latest sweep
      </h2>
      <p className="text-2xl font-semibold break-words">
        <Link className="underline-offset-4 hover:underline" href={href}>
          {label}
        </Link>
      </p>
    </div>
  );
}

/** The newest sweep that the filters leave: its best setup, how many setups pass, and a link to its page. */
export function LatestSweep({
  item,
  label,
}: {
  item: ListedSweep;
  label: string;
}) {
  const { outcome } = item;
  const href = sweepHref(item.id);
  if (outcome.kind !== "ok") {
    return (
      <Card aria-label="Latest sweep" role="region">
        <CardContent className="flex flex-col gap-4">
          <SweepLink href={href} label={label} />
          <p className="text-fail-strong">
            {outcome.kind === "unsupported"
              ? "Unsupported report. "
              : "Could not read this sweep. "}
            {outcome.message}
          </p>
        </CardContent>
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
    <Card aria-label="Latest sweep" role="region">
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-1">
            <SweepLink href={href} label={label} />
            <p className="text-muted-foreground">{timeText}</p>
            {best === undefined ? null : (
              <p>
                Best setup: <span className="font-semibold">{best.name}</span>
                {best.detail.length > 0 ? (
                  <span className="text-muted-foreground">
                    {" "}
                    · {best.detail}
                  </span>
                ) : null}
              </p>
            )}
          </div>
          <Button nativeButton={false} render={<Link href={href} />} size="lg">
            {headline.setups > 2 ? "Open ranking" : "Open sweep"}
          </Button>
        </div>
        <StatRow wide>
          <Stat
            label="Pass every must-pass check"
            note={unmeasuredText(item.unmeasured) || undefined}
            value={passedText(headline, item.unmeasured)}
          />
          {headline.bestCounted === null ? null : (
            <Stat
              label="Best setup's failures per item"
              value={formatPerItem(headline.bestCounted)}
            />
          )}
          {headline.bestRubric === null ? null : (
            <Stat
              label="Best setup's quality score"
              value={formatScore(headline.bestRubric)}
            />
          )}
        </StatRow>
      </CardContent>
    </Card>
  );
}

/** What the latest-sweep area says when the filters leave no sweep. */
export function NoSweeps() {
  return (
    <Panel title="Latest sweep">
      <p className="text-muted-foreground">
        No sweep matches these filters. Pick another sweep file or date range.
      </p>
    </Panel>
  );
}
