import { CheckIcon, MinusIcon, XIcon } from "lucide-react";
import Link from "next/link";

import { Chip } from "@/components/chip";
import {
  DataTable,
  numberCell,
  TBody,
  Td,
  THead,
  Th,
  Tr,
} from "@/components/data-table";
import { HoverTip } from "@/components/hover-tip";
import { InfoHead } from "@/components/info-tip";
import { Panel } from "@/components/panel";
import { RowBar } from "@/components/row-bar";
import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from "@/components/ui/pagination";
import {
  formatDay,
  formatDayTime,
  formatPerItem,
  formatScore,
  formatUsd,
} from "@/lib/reports/format.ts";
import { type ListedSweep, unmeasuredText } from "@/lib/reports/must-pass.ts";
import {
  pageNumbers,
  passedText,
  type SweepHeadline,
  sweepHeadline,
} from "@/lib/reports/overview-view.ts";
import {
  sweepHref,
  sweepListName,
  sweepModels,
} from "@/lib/reports/sweep-view.ts";
import { cn } from "@/lib/utils";

/** What hovering a row says: when the sweep ran, and the must-pass checks it did not measure. */
function rowTitle(item: ListedSweep): string {
  return [
    item.startedAt === undefined ? "" : formatDayTime(item.startedAt),
    unmeasuredText(item.unmeasured),
  ]
    .filter((part) => part.length > 0)
    .join(" · ");
}

/** The type and the day, such as "Memory · Dec 29". */
function TypeAndDay({ item, type }: { item: ListedSweep; type?: string }) {
  const day = item.date === undefined ? "Date unknown" : formatDay(item.date);
  return (
    <>
      {type}
      <span className="text-muted-foreground">
        {type === undefined ? day : ` · ${day}`}
      </span>
    </>
  );
}

/** The first two cells: the models, or the type when the summary names none, and how many setups ran. */
function NameCells({ item, setups }: { item: ListedSweep; setups: number }) {
  const model = sweepModels(item);
  const type = sweepListName(item);
  const named = model.length > 0;
  const name = named ? model : type;
  return (
    <>
      <Td>
        <Link
          className="font-semibold after:absolute after:inset-0"
          href={sweepHref(item.id)}
          // The link covers the row, so its title shows wherever you hover.
          title={rowTitle(item) || undefined}
        >
          {name}
        </Link>
        {setups > 1 ? (
          <span className="text-muted-foreground"> · {setups} setups</span>
        ) : null}
      </Td>
      <Td>
        <TypeAndDay item={item} type={named ? type : undefined} />
      </Td>
    </>
  );
}

/** How many setups passed: a green tick when all did, a red cross when none did, and "—" when nothing was measured. */
function MustPassCell({
  headline,
  item,
}: {
  headline: SweepHeadline;
  item: ListedSweep;
}) {
  const { passedHard, setups } = headline;
  const text = passedText(headline, item.unmeasured);
  const missing = unmeasuredText(item.unmeasured);
  if (setups === 0 || text === "—") {
    return "—";
  }
  const all = passedHard === setups;
  const none = passedHard === 0;
  return (
    <span
      className={cn(
        "flex items-center gap-1 whitespace-nowrap tabular-nums",
        all && "text-pass",
        none && "text-fail-strong"
      )}
    >
      {all ? <CheckIcon aria-hidden="true" className="size-4" /> : null}
      {none ? <XIcon aria-hidden="true" className="size-4" /> : null}
      {all || none ? null : <MinusIcon aria-hidden="true" className="size-4" />}
      {text}
      {missing.length > 0 ? <span className="sr-only">, {missing}</span> : null}
    </span>
  );
}

function SweepRow({ item, scale }: { item: ListedSweep; scale: number }) {
  const { outcome } = item;
  if (outcome.kind !== "ok") {
    return (
      <Tr className="relative">
        <NameCells item={item} setups={0} />
        <Td colSpan={4}>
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
  return (
    <Tr className="relative">
      <NameCells item={item} setups={headline.setups} />
      <Td>
        <MustPassCell headline={headline} item={item} />
      </Td>
      <Td>
        {headline.bestCounted === null ? (
          "—"
        ) : (
          <div className="flex items-center gap-2">
            <span className="w-8 flex-none tabular-nums">
              {formatPerItem(headline.bestCounted)}
            </span>
            <RowBar max={scale} tone="rate" value={headline.bestCounted} />
          </div>
        )}
      </Td>
      <Td className={numberCell}>{formatScore(headline.bestRubric)}</Td>
      <Td className={numberCell}>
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

/** What a full bar stands for: the most failures per item among the rows, rounded up to the next 0.05. */
function barScale(items: readonly ListedSweep[]): number {
  const most = Math.max(
    0,
    ...items.map((item) =>
      item.outcome.kind === "ok"
        ? (sweepHeadline(item.outcome.value).bestCounted ?? 0)
        : 0
    )
  );
  return Math.max(0.05, Math.ceil(most * 20 - 1e-9) / 20);
}

interface SweepColumn {
  /** A column of numbers, against its right edge. */
  end?: boolean;
  /** What hovering the heading says. */
  help: string;
  name: string;
  width: string;
}

const columns: readonly SweepColumn[] = [
  {
    help: "The chat models it ran.",
    name: "Model",
    width: "30%",
  },
  {
    help: "Its sweep file, and the day it ran.",
    name: "Sweep",
    width: "17%",
  },
  {
    help: "Setups that passed every must-pass check that was measured.",
    name: "Must-pass",
    width: "14%",
  },
  {
    help: "For the best setup. Lower is better.",
    name: "Failures per item",
    width: "19%",
  },
  {
    end: true,
    help: "The best setup's rubric score, 0 to 1. Higher is better.",
    name: "Quality",
    width: "11%",
  },
  {
    end: true,
    help: "The judge and the simulated user, at API prices.",
    name: "Cost",
    width: "9%",
  },
];

/** What an arrow with no page to go to looks like. */
const noPage = {
  "aria-disabled": true,
  className: "pointer-events-none opacity-50",
  tabIndex: -1,
} as const;

function hrefOf(page: number): string {
  return page > 1 ? `/?page=${page}` : "/";
}

function TablePages({ page, pages }: { page: number; pages: number }) {
  return (
    <Pagination aria-label="Pages of sweeps">
      <PaginationContent>
        <PaginationItem>
          <PaginationPrevious
            href={hrefOf(Math.max(page - 1, 1))}
            scroll={false}
            {...(page === 1 ? noPage : {})}
          />
        </PaginationItem>
        {pageNumbers(page, pages).map((number, index, all) => (
          <PaginationItem key={number ?? `after-${all[index - 1]}`}>
            {number === null ? (
              <PaginationEllipsis />
            ) : (
              <PaginationLink
                aria-label={`Page ${number}`}
                href={hrefOf(number)}
                isActive={number === page}
                scroll={false}
              >
                {number}
              </PaginationLink>
            )}
          </PaginationItem>
        ))}
        <PaginationItem>
          <PaginationNext
            href={hrefOf(Math.min(page + 1, pages))}
            scroll={false}
            {...(page === pages ? noPage : {})}
          />
        </PaginationItem>
      </PaginationContent>
    </Pagination>
  );
}

/** One page of the sweeps in a card, one row each, with links to the other pages below it. */
export function AllSweepsTable({
  count,
  page,
  pages,
  rows,
}: {
  /** Which rows are shown, such as "1–10 of 19". Missing when there is one page. */
  count?: string;
  page: number;
  pages: number;
  rows: readonly ListedSweep[];
}) {
  const scale = barScale(rows);
  return (
    <>
      <Panel
        right={
          count === undefined ? undefined : (
            <span className="text-muted-foreground">{count}</span>
          )
        }
        title="All sweeps"
      >
        <DataTable
          aria-label="Sweeps"
          className="table-fixed [&_td]:h-11"
          minWidth={880}
        >
          <THead>
            <Tr className="hover:bg-transparent">
              {columns.map((column) => (
                <Th
                  className="p-0"
                  key={column.name}
                  scope="col"
                  style={{ width: column.width }}
                >
                  <InfoHead content={column.help} end={column.end}>
                    {column.name}
                  </InfoHead>
                </Th>
              ))}
            </Tr>
          </THead>
          <TBody>
            {rows.map((item) => (
              <SweepRow item={item} key={item.id} scale={scale} />
            ))}
          </TBody>
        </DataTable>
      </Panel>
      {pages > 1 ? <TablePages page={page} pages={pages} /> : null}
    </>
  );
}
