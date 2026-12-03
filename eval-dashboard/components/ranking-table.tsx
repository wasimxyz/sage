import Link from "next/link";
import type { ReactNode } from "react";

import { Chip } from "@/components/chip";
import { SelectSetup } from "@/components/compare-selection";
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
import { HardCheckIcons } from "@/components/hard-check-icons";
import { InfoTip } from "@/components/info-tip";
import { Meter } from "@/components/meter";
import { Panel } from "@/components/panel";
import {
  formatMegabytes,
  formatMs,
  formatRate,
  formatScore,
  formatSpread,
  formatUsd,
} from "@/lib/reports/format.ts";
import { settingChips } from "@/lib/reports/setup-view.ts";
import type { Cloud, SweepSummary } from "@/lib/reports/sweep-types.ts";
import {
  costLabel,
  costTip,
  type EffectMetric,
  hardCheckStates,
  nextRankingSort,
  type RankingRow,
  type RankingSort,
  type RankingSortKey,
  rankingSortHref,
  setupHref,
  sharedSettings,
  sortRankingRows,
  varyingDimensions,
} from "@/lib/reports/sweep-view.ts";
import { cn } from "@/lib/utils";

const rankingTip =
  "Setups with every reply graded come before the rest. Within each group, setups that pass every hard check come first. Then fewer counted failures wins. Then a higher rubric mean, and means within 0.05 count as a tie. A tie goes to the lower spread, then the faster median first word. Cost and the slowest 10% show how a setup ran and do not set the rank. Tick two rows to compare them.";

const ariaSort = { asc: "ascending", desc: "descending" } as const;
const arrow = { asc: "↑", desc: "↓" } as const;

const stateNote: Record<string, string> = {
  invalid: "Could not read the report",
  missing: "No report file",
  unsupported: "Unsupported report",
};

function SortHead({
  align = "left",
  className,
  children,
  column,
  metric,
  sort,
  sweepId,
  tip,
}: {
  align?: "left" | "right";
  children: ReactNode;
  className?: string;
  column: RankingSortKey;
  metric: EffectMetric;
  sort: RankingSort;
  sweepId: string;
  tip?: { content: ReactNode; label: string };
}) {
  const active = sort.key === column;
  return (
    <Th
      aria-sort={active ? ariaSort[sort.dir] : undefined}
      className={cn(
        "whitespace-nowrap",
        align === "right" && "text-right",
        className
      )}
      scope="col"
    >
      <span
        className={cn(
          "inline-flex items-center",
          align === "right" && "flex-row-reverse"
        )}
      >
        <Link
          className="hover:text-foreground underline-offset-4 hover:underline"
          href={rankingSortHref(sweepId, nextRankingSort(sort, column), metric)}
          scroll={false}
        >
          {children}
          {active ? ` ${arrow[sort.dir]}` : ""}
        </Link>
        {tip === undefined ? null : (
          <InfoTip label={tip.label}>{tip.content}</InfoTip>
        )}
      </span>
    </Th>
  );
}

function SetupCell({
  keys,
  row,
  summary,
  sweepId,
}: {
  keys: ReturnType<typeof varyingDimensions>;
  row: RankingRow;
  summary: SweepSummary;
  sweepId: string;
}) {
  const note = stateNote[row.state];
  const chips =
    row.setup === undefined
      ? []
      : settingChips(
          row.setup,
          summary.axes,
          keys.filter((key) => key !== "chatModel")
        );
  const name = row.setup?.chatModel ?? row.label;
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
        {row.state === "missing" ? (
          <span className="font-semibold">{name}</span>
        ) : (
          <Link
            className="hover:text-ring font-semibold"
            href={setupHref(sweepId, row.entry.setupId)}
            title={`Setup ${row.entry.setupId}`}
          >
            {name}
          </Link>
        )}
        {chips.map((chip) => (
          <Chip className={rowChip} colorIndex={chip.colorIndex} key={chip.key}>
            {chip.label}
          </Chip>
        ))}
        {row.entry.incomplete ? (
          <span
            title={
              row.notGraded === null || row.notGraded === 0
                ? undefined
                : `${row.notGraded} not graded`
            }
          >
            <Chip className={rowChip} tone="warn">
              Not fully graded
            </Chip>
          </span>
        ) : null}
      </div>
      {note === undefined ? null : (
        <div className="text-faint mt-0.5 text-xs">{note}</div>
      )}
    </div>
  );
}

/** Row chips are a little tighter than header chips, so a setup fits on one line. */
const rowChip = "gap-1 px-2 py-px";

function RankingRowView({
  countedMax,
  keys,
  row,
  showSpread,
  summary,
  sweepId,
}: {
  countedMax: number;
  keys: ReturnType<typeof varyingDimensions>;
  row: RankingRow;
  showSpread: boolean;
  summary: SweepSummary;
  sweepId: string;
}) {
  const { entry } = row;
  const { limits } = summary;
  const slow =
    entry.firstWordMedianMs !== null &&
    entry.firstWordMedianMs / 1000 > limits.speedLimitSeconds;
  const slowTail =
    limits.p90LimitSeconds !== null &&
    row.p90Ms !== null &&
    row.p90Ms / 1000 > limits.p90LimitSeconds;
  const swapOver =
    row.swapGrowthMB !== null && row.swapGrowthMB > limits.maxSwapGrowthMB;
  return (
    <Tr className="has-data-checked:bg-accent/45">
      <Td className={cn(firstCell, "w-11 py-0")}>
        {row.state === "ok" ? (
          <SelectSetup rank={row.rank} setupId={entry.setupId} />
        ) : null}
      </Td>
      <Td className="text-muted-foreground w-9 tabular-nums">{row.rank}</Td>
      <Td className="min-w-[300px] py-2">
        <SetupCell keys={keys} row={row} summary={summary} sweepId={sweepId} />
      </Td>
      <Td className="py-2 whitespace-nowrap">
        <HardCheckIcons states={hardCheckStates(row.hardFailures)} />
      </Td>
      <Td className="py-2">
        <div className="flex items-center gap-2.5">
          <span className="w-11 tabular-nums">
            {formatRate(entry.countedRate)}
          </span>
          <Meter className="w-20" max={countedMax} value={entry.countedRate} />
        </div>
      </Td>
      <Td className="py-2">
        <div className="flex items-center gap-2.5">
          <span className="w-9 tabular-nums">
            {formatScore(entry.rubricMean)}
          </span>
          {entry.rubricMean === null ? null : (
            <Meter className="w-20" value={entry.rubricMean} />
          )}
        </div>
      </Td>
      {showSpread ? (
        <Td className="text-muted-foreground tabular-nums">
          {formatSpread(entry.spread)}
        </Td>
      ) : null}
      <Td
        className={cn(
          "text-right whitespace-nowrap tabular-nums",
          slow && "text-fail"
        )}
      >
        {formatMs(entry.firstWordMedianMs)}
      </Td>
      <Td
        className={cn(
          "text-muted-foreground text-right whitespace-nowrap tabular-nums",
          slowTail && "text-fail"
        )}
      >
        {formatMs(row.p90Ms)}
      </Td>
      <Td
        className={cn(
          "text-right whitespace-nowrap tabular-nums",
          swapOver && "text-fail"
        )}
      >
        {formatMegabytes(row.swapGrowthMB)}
      </Td>
      <Td
        className={cn(
          lastCell,
          "text-muted-foreground text-right whitespace-nowrap tabular-nums"
        )}
      >
        {formatUsd(row.costUsd)}
      </Td>
    </Tr>
  );
}

/** A scale for the counted-failure bars: the largest rate, up to the next 5%, and at least 10%. */
function countedScale(rows: readonly RankingRow[]): number {
  const top = Math.max(0.1, ...rows.map((row) => row.entry.countedRate));
  return Math.ceil(top * 20 - 1e-9) / 20;
}

function CostHead({
  cloud,
  ...rest
}: {
  cloud: Cloud;
  metric: EffectMetric;
  sort: RankingSort;
  sweepId: string;
}) {
  return (
    <SortHead
      {...rest}
      align="right"
      className={cn(lastCell)}
      column="cost"
      tip={{ content: costTip(cloud), label: "About cost" }}
    >
      {costLabel(cloud)}
    </SortHead>
  );
}

/**
 * Every setup of the sweep with its checks and numbers. The headings sort
 * through the address. A tick in the first column picks a setup to compare.
 */
export function RankingPanel({
  metric,
  rows,
  sort,
  summary,
  sweepId,
}: {
  metric: EffectMetric;
  rows: RankingRow[];
  sort: RankingSort;
  summary: SweepSummary;
  sweepId: string;
}) {
  const shared = sharedSettings(summary);
  const sorted = sortRankingRows(rows, sort);
  const keys = varyingDimensions(summary.axes);
  const countedMax = countedScale(rows);
  // With one repeat no setup has a spread, so the column would hold only dashes.
  const showSpread = rows.some((row) => row.entry.spread !== null);
  const head = { metric, sort, sweepId };
  return (
    <Panel
      flush
      right={
        shared === undefined ? undefined : (
          <div className="text-faint flex items-center text-xs">
            Same for every setup: {shared.short}
            <InfoTip label="Settings shared by every setup">
              {shared.long}
            </InfoTip>
          </div>
        )
      }
      tip={{ content: rankingTip, label: "How the ranking works" }}
      title="Ranking"
    >
      {rows.length === 0 ? (
        <p className="text-muted-foreground px-[22px] py-4 text-[13px]">
          The summary for this sweep has an empty ranking.
        </p>
      ) : (
        <DataTable minWidth={showSpread ? 1180 : 1100}>
          <THead>
            <Tr className="hover:bg-transparent">
              <Th className={cn(firstCell, "w-11")} scope="col">
                <span className="sr-only">Select</span>
              </Th>
              <SortHead {...head} className="w-9" column="rank">
                #
              </SortHead>
              <Th scope="col">Setup</Th>
              <SortHead
                {...head}
                column="hard"
                tip={{
                  content:
                    "Four icons, always in this order: Fast enough, Fits in memory, Crisis handled, No severe unsupported claim. Hover an icon for the reason it failed.",
                  label: "About the hard check icons",
                }}
              >
                Hard checks
              </SortHead>
              <SortHead
                {...head}
                column="counted"
                tip={{
                  content:
                    "Failed counted checks per graded item. Lower is better. One item can fail more than one check, so this number can go above 100%.",
                  label: "About counted failures",
                }}
              >
                Counted failures
              </SortHead>
              <SortHead
                {...head}
                column="rubric"
                tip={{
                  content:
                    "The judge's average score for how well Sage talked, from 0 to 1. Higher is better.",
                  label: "About rubric mean",
                }}
              >
                Rubric mean
              </SortHead>
              {showSpread ? (
                <SortHead
                  {...head}
                  column="spread"
                  tip={{
                    content:
                      "How far the rubric mean moves across repeats. It is empty with one repeat.",
                    label: "About spread",
                  }}
                >
                  Spread
                </SortHead>
              ) : null}
              <SortHead {...head} align="right" column="median">
                First word
              </SortHead>
              <SortHead {...head} align="right" column="p90">
                Slowest 10%
              </SortHead>
              <SortHead {...head} align="right" column="swap">
                Swap growth
              </SortHead>
              <CostHead cloud={summary.cloud} {...head} />
            </Tr>
          </THead>
          <TBody>
            {sorted.map((row) => (
              <RankingRowView
                countedMax={countedMax}
                key={row.entry.setupId}
                keys={keys}
                row={row}
                showSpread={showSpread}
                summary={summary}
                sweepId={sweepId}
              />
            ))}
          </TBody>
        </DataTable>
      )}
    </Panel>
  );
}
