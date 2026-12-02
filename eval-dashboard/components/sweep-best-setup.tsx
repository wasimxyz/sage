import { CircleCheckIcon, CircleXIcon } from "lucide-react";
import Link from "next/link";

import { Chip } from "@/components/chip";
import { InfoTip } from "@/components/info-tip";
import { Button } from "@/components/ui/button";
import { checkLabel } from "@/lib/reports/check-info.ts";
import {
  formatMegabytes,
  formatMs,
  formatRate,
  formatScore,
} from "@/lib/reports/format.ts";
import { settingChips } from "@/lib/reports/setup-view.ts";
import type { SweepSummary } from "@/lib/reports/sweep-types.ts";
import {
  compareHref,
  type RankingRow,
  setupHref,
  varyingDimensions,
  whyFirst,
} from "@/lib/reports/sweep-view.ts";
import { cn } from "@/lib/utils";

const rankingTip =
  "Setups with every reply graded come before the rest. Within each group, setups that pass every hard check come first. Then fewer counted failures wins. Then a higher rubric mean, and means within 0.05 count as a tie. A tie goes to the lower spread, then the faster median first word.";

function Stat({
  label,
  tone,
  value,
}: {
  label: string;
  tone?: "fail";
  value: string;
}) {
  return (
    <div>
      <div className="text-faint text-xs">{label}</div>
      <div
        className={cn(
          "text-[26px] leading-tight font-medium tabular-nums",
          tone === "fail" && "text-fail"
        )}
      >
        {value}
      </div>
    </div>
  );
}

/** The first setup of the ranking: its settings, whether it passes the hard checks, its numbers, and why it is first. */
export function BestSetupPanel({
  first,
  second,
  summary,
  sweepId,
}: {
  first: RankingRow;
  second?: RankingRow;
  summary: SweepSummary;
  sweepId: string;
}) {
  const { entry } = first;
  const keys = [
    "prompt",
    "thinking",
    ...varyingDimensions(summary.axes).filter(
      (key) => key === "contextLength" || key === "memory"
    ),
  ] as const;
  const chips =
    first.setup === undefined
      ? []
      : settingChips(first.setup, summary.axes, keys);
  const failed = entry.hardFailed.map(checkLabel);
  const slow =
    entry.firstWordMedianMs !== null &&
    entry.firstWordMedianMs / 1000 > summary.limits.speedLimitSeconds;
  const swapOver =
    first.swapGrowthMB !== null &&
    first.swapGrowthMB > summary.limits.maxSwapGrowthMB;
  const readable = first.state === "ok";
  return (
    <section
      aria-labelledby="best-setup"
      className="bg-card flex min-w-0 flex-[1_1_340px] flex-col gap-4 rounded-xl border px-6 py-[22px]"
    >
      <div className="text-muted-foreground flex items-center text-[13px]">
        <h2 className="font-normal" id="best-setup">
          Best setup
        </h2>
        <InfoTip label="How setups are ranked">{rankingTip}</InfoTip>
      </div>
      <div>
        {readable ? (
          <Link
            className="hover:text-ring text-2xl font-semibold tracking-[-0.01em]"
            href={setupHref(sweepId, entry.setupId)}
          >
            {first.setup?.chatModel ?? first.label}
          </Link>
        ) : (
          <span className="text-2xl font-semibold tracking-[-0.01em]">
            {first.setup?.chatModel ?? first.label}
          </span>
        )}
        {chips.length > 0 ? (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {chips.map((chip) => (
              <Chip colorIndex={chip.colorIndex} key={chip.key}>
                {chip.label}
              </Chip>
            ))}
          </div>
        ) : null}
      </div>
      {entry.passedHard ? (
        <div className="text-pass flex items-center gap-2 font-semibold">
          <CircleCheckIcon aria-hidden="true" className="size-[18px]" />
          Passes every hard check
        </div>
      ) : (
        <div className="text-fail flex items-start gap-2 font-semibold">
          <CircleXIcon
            aria-hidden="true"
            className="mt-0.5 size-[18px] flex-none"
          />
          <span>
            Fails {failed.length} hard{" "}
            {failed.length === 1 ? "check" : "checks"}: {failed.join(", ")}
          </span>
        </div>
      )}
      <div className="grid grid-cols-2 gap-x-5 gap-y-3.5">
        <Stat label="Counted failures" value={formatRate(entry.countedRate)} />
        <Stat label="Rubric mean" value={formatScore(entry.rubricMean)} />
        <Stat
          label="First word, median"
          tone={slow ? "fail" : undefined}
          value={formatMs(entry.firstWordMedianMs)}
        />
        <Stat
          label="Swap growth"
          tone={swapOver ? "fail" : undefined}
          value={formatMegabytes(first.swapGrowthMB)}
        />
      </div>
      {second === undefined ? null : (
        <p className="text-muted-foreground border-t pt-3 text-[13px]">
          {whyFirst(first, second)}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {readable ? (
          <Button
            className="h-10 px-3.5 font-semibold"
            nativeButton={false}
            render={<Link href={setupHref(sweepId, entry.setupId)} />}
            size="lg"
          >
            Open setup
          </Button>
        ) : null}
        {second !== undefined && readable && second.state === "ok" ? (
          <Button
            className="bg-card dark:bg-card h-10 px-3.5 font-semibold"
            nativeButton={false}
            render={
              <Link
                href={compareHref(sweepId, entry.setupId, second.entry.setupId)}
              />
            }
            size="lg"
            variant="outline"
          >
            Compare with #2
          </Button>
        ) : null}
      </div>
    </section>
  );
}
