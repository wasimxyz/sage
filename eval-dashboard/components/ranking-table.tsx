import Link from "next/link";
import type { ReactNode } from "react";

import { CompareSelected, SelectSetup } from "@/components/compare-selection";
import {
  DataTable,
  numberCell,
  TBody,
  Td,
  THead,
  Th,
  Tr,
} from "@/components/data-table";
import { Panel } from "@/components/panel";
import { RowBar } from "@/components/row-bar";
import {
  formatMs,
  formatRate,
  formatScore,
  formatUsd,
} from "@/lib/reports/format.ts";
import type { SweepSummary } from "@/lib/reports/sweep-types.ts";
import {
  type EffectMetric,
  mustPassCell,
  nextRankingSort,
  passCountText,
  type RankingRow,
  type RankingSort,
  type RankingSortKey,
  rankingSortHref,
  settingsLine,
  setupHref,
  sortRankingRows,
} from "@/lib/reports/sweep-view.ts";
import { cn } from "@/lib/utils";

const rankingTip =
  "Setups with every reply graded come before the rest. Within each group, setups that pass every must-pass check come first. Then the lower failure rate wins, which is failed counted checks per graded item. Then the higher quality score, the judge's average from 0 to 1, and scores within 0.05 count as a tie. A tie goes to the steadier scores, then the shorter wait. Cost shows how a setup ran and does not set the rank.";

const ariaSort = { asc: "ascending", desc: "descending" } as const;
const arrow = { asc: "↑", desc: "↓" } as const;

const stateNote: Record<string, string> = {
  invalid: "could not read the report",
  missing: "no report file",
  unsupported: "unsupported report",
};

function SortHead({
  children,
  className,
  column,
  metric,
  setups,
  sort,
  sweepId,
}: {
  children: ReactNode;
  className?: string;
  column: RankingSortKey;
  metric: EffectMetric;
  /** How many setups the sweep ranks. */
  setups: number;
  sort: RankingSort;
  sweepId: string;
}) {
  const active = sort.key === column;
  return (
    <Th
      aria-sort={active ? ariaSort[sort.dir] : undefined}
      className={cn("whitespace-nowrap", className)}
      scope="col"
    >
      <Link
        className="hover:text-foreground underline-offset-4 hover:underline"
        href={rankingSortHref(
          sweepId,
          nextRankingSort(sort, column),
          metric,
          setups
        )}
        scroll={false}
      >
        {children}
        {active ? ` ${arrow[sort.dir]}` : ""}
      </Link>
    </Th>
  );
}

/** The chat model, then the settings that tell the sweep's setups apart. The whole text opens the report. */
function SetupCell({
  row,
  summary,
  sweepId,
}: {
  row: RankingRow;
  summary: SweepSummary;
  sweepId: string;
}) {
  const notes = [
    row.setup === undefined ? "" : settingsLine(row.setup, summary.axes),
    stateNote[row.state] ?? "",
  ].filter((note) => note.length > 0);
  const text = (
    <>
      <span className="font-semibold">{row.setup?.chatModel ?? row.label}</span>
      {notes.length === 0 ? null : (
        <span className="text-muted-foreground"> · {notes.join(" · ")}</span>
      )}
    </>
  );
  return row.state === "missing" ? (
    text
  ) : (
    <Link
      className="underline-offset-4 hover:underline"
      href={setupHref(sweepId, row.entry.setupId)}
      title={`Setup ${row.entry.setupId}`}
    >
      {text}
    </Link>
  );
}

function RankingRowView({
  row,
  scale,
  summary,
  sweepId,
}: {
  row: RankingRow;
  /** The failure rate at the end of the bars. */
  scale: number;
  summary: SweepSummary;
  sweepId: string;
}) {
  const { entry } = row;
  const slow =
    entry.firstWordMedianMs !== null &&
    entry.firstWordMedianMs / 1000 > summary.limits.speedLimitSeconds;
  return (
    <Tr>
      <Td>
        {row.state === "ok" ? (
          <SelectSetup rank={row.rank} setupId={entry.setupId} />
        ) : null}
      </Td>
      <Td className="text-muted-foreground tabular-nums">{row.rank}</Td>
      <Td className="break-words">
        <SetupCell row={row} summary={summary} sweepId={sweepId} />
      </Td>
      <Td>
        <span
          className={
            entry.hardFailed.length === 0 ? "text-pass" : "text-fail-strong"
          }
        >
          {mustPassCell(entry)}
        </span>
        {entry.incomplete ? (
          <span
            className="text-muted-foreground"
            title={
              row.notGraded === null || row.notGraded === 0
                ? undefined
                : `${row.notGraded} not graded`
            }
          >
            {" "}
            · not fully graded
          </span>
        ) : null}
      </Td>
      <Td>
        <div className="flex items-center gap-2">
          <span className="w-12 flex-none text-right tabular-nums">
            {formatRate(entry.countedRate)}
          </span>
          <RowBar max={scale} tone="rate" value={entry.countedRate} />
        </div>
      </Td>
      <Td className={numberCell}>{formatScore(entry.rubricMean)}</Td>
      <Td
        className={cn(
          numberCell,
          "whitespace-nowrap",
          slow && "text-fail-strong"
        )}
      >
        {formatMs(entry.firstWordMedianMs)}
      </Td>
      <Td className={numberCell}>{formatUsd(row.costUsd)}</Td>
    </Tr>
  );
}

/** The end of the failure-rate bars: the highest rate in the sweep, rounded up to the next 10%. */
function rateScale(rows: readonly RankingRow[]): number {
  const top = Math.max(0, ...rows.map((row) => row.entry.countedRate));
  return Math.max(0.1, Math.ceil(top * 10 - 1e-9) / 10);
}

/** The width of each column, so the numbers line up at any page width. */
const columnWidths = ["4%", "4%", "32%", "22%", "17%", "7%", "7%", "7%"];

/**
 * Every setup of the sweep with its must-pass checks and numbers. The headings
 * sort through the address. A tick in the first column picks a setup to compare.
 */
export function RankingPanel({
  metric,
  rows,
  sort,
  summary,
  sweepId,
}: {
  metric: EffectMetric;
  rows: readonly RankingRow[];
  sort: RankingSort;
  summary: SweepSummary;
  sweepId: string;
}) {
  const scale = rateScale(rows);
  const head = { metric, setups: rows.length, sort, sweepId };
  return (
    <Panel
      note={passCountText(summary)}
      right={<CompareSelected />}
      tip={{ content: rankingTip, label: "How the ranking works" }}
      title="Ranking"
    >
      <DataTable className="table-fixed" minWidth={880}>
        <colgroup>
          {columnWidths.map((width, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the columns never move
            <col key={index} style={{ width }} />
          ))}
        </colgroup>
        <THead>
          <Tr className="hover:bg-transparent">
            <Th scope="col">
              <span className="sr-only">Compare</span>
            </Th>
            <SortHead {...head} column="rank">
              #
            </SortHead>
            <Th scope="col">Setup</Th>
            <SortHead {...head} column="hard">
              Must-pass checks
            </SortHead>
            <SortHead {...head} column="counted">
              Failure rate
            </SortHead>
            <SortHead {...head} className="text-right" column="rubric">
              Quality
            </SortHead>
            <SortHead {...head} className="text-right" column="median">
              Wait
            </SortHead>
            <SortHead {...head} className="text-right" column="cost">
              Cost
            </SortHead>
          </Tr>
        </THead>
        <TBody>
          {sortRankingRows(rows, sort).map((row) => (
            <RankingRowView
              key={row.entry.setupId}
              row={row}
              scale={scale}
              summary={summary}
              sweepId={sweepId}
            />
          ))}
        </TBody>
      </DataTable>
    </Panel>
  );
}
