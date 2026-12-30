import Link from "next/link";

import { MustPassIcon } from "@/components/must-pass-icon";
import { Stat, StatRow } from "@/components/stat";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  formatMs,
  formatPerItem,
  formatScore,
  formatUsd,
} from "@/lib/reports/format.ts";
import type { SweepSummary } from "@/lib/reports/sweep-types.ts";
import {
  bestSetupSentence,
  compareHref,
  type RankingRow,
  resultOf,
  settingsLine,
  setupHref,
} from "@/lib/reports/sweep-view.ts";

/** The first setup of the ranking: its settings, why it is first, its numbers, and where to go next. */
export function BestSetupPanel({
  rows,
  summary,
  sweepId,
}: {
  /** The ranking, the best setup first. */
  rows: readonly RankingRow[];
  summary: SweepSummary;
  sweepId: string;
}) {
  const [first, second] = rows;
  if (first === undefined) {
    return null;
  }
  const { entry } = first;
  const name = first.setup?.chatModel ?? first.label;
  const settings =
    first.setup === undefined ? "" : settingsLine(first.setup, summary.axes);
  const readable = first.state === "ok";
  return (
    <Card aria-labelledby="best-setup" role="region">
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2
            className="text-muted-foreground text-sm font-normal"
            id="best-setup"
          >
            Best setup
          </h2>
          <p className="text-2xl font-semibold break-words">
            {readable ? (
              <Link
                className="underline-offset-4 hover:underline"
                href={setupHref(sweepId, entry.setupId)}
              >
                {name}
              </Link>
            ) : (
              name
            )}
          </p>
          {settings.length === 0 ? null : (
            <p className="text-muted-foreground">{settings}</p>
          )}
        </div>
        <p className="flex items-start gap-2">
          <MustPassIcon className="size-5" result={resultOf(first)} />
          {bestSetupSentence(rows)}
        </p>
        <StatRow>
          <Stat
            label="Failures per item"
            value={formatPerItem(entry.countedRate)}
          />
          {entry.rubricMean === null ? null : (
            <Stat label="Quality score" value={formatScore(entry.rubricMean)} />
          )}
          {entry.firstWordMedianMs === null ? null : (
            <Stat
              label="Wait for first word"
              value={formatMs(entry.firstWordMedianMs)}
            />
          )}
          <Stat label="Cost" value={formatUsd(first.costUsd)} />
        </StatRow>
        {readable ? (
          <div className="flex flex-wrap gap-2">
            <Button
              nativeButton={false}
              render={<Link href={setupHref(sweepId, entry.setupId)} />}
              size="lg"
            >
              Open report
            </Button>
            {second?.state === "ok" ? (
              <Button
                nativeButton={false}
                render={
                  <Link
                    href={compareHref(
                      sweepId,
                      entry.setupId,
                      second.entry.setupId
                    )}
                  />
                }
                size="lg"
                variant="outline"
              >
                Compare with #2
              </Button>
            ) : null}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
