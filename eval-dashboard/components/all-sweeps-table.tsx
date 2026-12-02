import Link from "next/link";
import { Chip } from "@/components/chip";
import {
  DataTable,
  firstCell,
  lastCell,
  TBody,
  Td,
  THead,
  Th,
  Tr,
} from "@/components/data-table";
import { HoverTip } from "@/components/hover-tip";
import { InfoTip } from "@/components/info-tip";
import { Meter } from "@/components/meter";
import { Panel } from "@/components/panel";
import {
  formatDate,
  formatDayTime,
  formatHours,
  formatRate,
  formatScore,
  formatUsd,
} from "@/lib/reports/format.ts";
import { sweepHeadline, topSetupParts } from "@/lib/reports/overview-view.ts";
import type { SweepListItem } from "@/lib/reports/sweep-types.ts";
import { sweepHref, sweepListName } from "@/lib/reports/sweep-view.ts";
import { cn } from "@/lib/utils";

function whenOf(item: SweepListItem): string {
  if (item.startedAt !== undefined) {
    return formatDayTime(item.startedAt);
  }
  return item.date === undefined ? "Date unknown" : formatDate(item.date);
}

function SweepCell({ item }: { item: SweepListItem }) {
  return (
    <>
      <Link
        className="hover:text-ring font-semibold after:absolute after:inset-0"
        href={sweepHref(item.id)}
      >
        {sweepListName(item)}
      </Link>
      <div className="text-faint text-xs">{whenOf(item)}</div>
    </>
  );
}

function SweepRow({ item }: { item: SweepListItem }) {
  const { outcome } = item;
  if (outcome.kind !== "ok") {
    return (
      <Tr className="relative">
        <Td className={firstCell}>
          <SweepCell item={item} />
        </Td>
        <Td className={lastCell} colSpan={7}>
          <Chip tone="fail">
            {outcome.kind === "unsupported"
              ? "Unsupported report"
              : "Could not read"}
          </Chip>{" "}
          <span className="text-muted-foreground">{outcome.message}</span>
        </Td>
      </Tr>
    );
  }
  const headline = sweepHeadline(outcome.value);
  const best = topSetupParts(item);
  return (
    <Tr className="relative">
      <Td className={firstCell}>
        <SweepCell item={item} />
      </Td>
      <Td className="text-right tabular-nums">{headline.setups}</Td>
      <Td>
        {best === undefined ? (
          <span className="text-muted-foreground">No setups ranked</span>
        ) : (
          <>
            {best.name}
            {best.detail.length > 0 ? (
              <div className="text-faint text-xs">{best.detail}</div>
            ) : null}
          </>
        )}
      </Td>
      <Td>
        <div className="flex items-center gap-2.5">
          <Meter
            className="[&_[data-slot=progress-track]]:bg-fail-soft w-20"
            label={`${headline.passedHard} of ${headline.setups} setups pass every hard check`}
            max={headline.setups}
            tone="pass"
            value={headline.passedHard}
          />
          <span className="whitespace-nowrap tabular-nums">
            {headline.passedHard} of {headline.setups}
          </span>
        </div>
      </Td>
      <Td className="text-right tabular-nums">
        {headline.bestCounted === null ? "—" : formatRate(headline.bestCounted)}
      </Td>
      <Td className="text-right tabular-nums">
        {formatScore(headline.bestRubric)}
      </Td>
      <Td className="text-muted-foreground text-right whitespace-nowrap tabular-nums">
        {formatHours(headline.hours)}
      </Td>
      <Td
        className={cn(
          lastCell,
          "text-muted-foreground text-right whitespace-nowrap tabular-nums"
        )}
      >
        {outcome.value.cloud === "claude" ? (
          <HoverTip content="At API prices">
            <span>{formatUsd(outcome.value.actual.costUsd)}</span>
          </HoverTip>
        ) : (
          formatUsd(outcome.value.actual.costUsd)
        )}
      </Td>
    </Tr>
  );
}

/** Every sweep the filters leave, newest first, one row each. */
export function AllSweepsTable({
  items,
  total,
}: {
  items: readonly SweepListItem[];
  /** How many sweeps there are before the filters. */
  total: number;
}) {
  return (
    <Panel
      flush
      right={
        items.length === total ? undefined : (
          <span className="text-faint text-xs">
            Showing {items.length} of {total}
          </span>
        )
      }
      title="All sweeps"
    >
      {items.length === 0 ? (
        <p className="text-muted-foreground px-[22px] py-4 text-[13px]">
          No sweep matches these filters.
        </p>
      ) : (
        <DataTable minWidth={960}>
          <THead>
            <Tr className="hover:bg-transparent">
              <Th className={firstCell} scope="col">
                Sweep
              </Th>
              <Th className="text-right" scope="col">
                Setups
              </Th>
              <Th scope="col">
                <span className="inline-flex items-center">
                  Best setup
                  <InfoTip label="About the best setup">
                    The first setup in the sweep's ranking. The counted failures
                    and rubric mean in this row are its own.
                  </InfoTip>
                </span>
              </Th>
              <Th scope="col">
                <span className="inline-flex items-center">
                  Pass every hard check
                  <InfoTip label="About this column">
                    How many setups in the sweep passed all four hard checks. A
                    setup that fails one can still rank, but it is not ready to
                    ship.
                  </InfoTip>
                </span>
              </Th>
              <Th className="text-right" scope="col">
                Best counted failures
              </Th>
              <Th className="text-right" scope="col">
                Best rubric mean
              </Th>
              <Th className="text-right" scope="col">
                Run time
              </Th>
              <Th className={cn(lastCell, "text-right")} scope="col">
                <span className="inline-flex flex-row-reverse items-center">
                  Cost
                  <InfoTip label="About cost">
                    What the judge and the simulated user cost. A sweep that ran
                    on a Claude plan shows its cost at API prices, which you did
                    not pay unless usage credits are on.
                  </InfoTip>
                </span>
              </Th>
            </Tr>
          </THead>
          <TBody>
            {items.map((item) => (
              <SweepRow item={item} key={item.id} />
            ))}
          </TBody>
        </DataTable>
      )}
    </Panel>
  );
}
