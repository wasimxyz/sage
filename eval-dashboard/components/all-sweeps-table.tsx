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
  formatDate,
  formatDayTime,
  formatHours,
  formatPerItem,
  formatScore,
  formatUsd,
} from "@/lib/reports/format.ts";
import { type ListedSweep, unmeasuredText } from "@/lib/reports/must-pass.ts";
import {
  pageNumbers,
  pageOf,
  passedText,
  sweepHeadline,
  topSetupParts,
} from "@/lib/reports/overview-view.ts";
import {
  sweepHref,
  sweepListName,
  sweepModels,
} from "@/lib/reports/sweep-view.ts";

function whenOf(item: ListedSweep): string {
  if (item.startedAt !== undefined) {
    return formatDayTime(item.startedAt);
  }
  return item.date === undefined ? "Date unknown" : formatDate(item.date);
}

function SweepCell({ item }: { item: ListedSweep }) {
  const model = sweepModels(item);
  const type = sweepListName(item);
  const name = model.length > 0 ? model : type;
  return (
    <>
      <Link
        className="font-semibold underline-offset-4 after:absolute after:inset-0 hover:underline"
        href={sweepHref(item.id)}
      >
        {name}
      </Link>
      <div className="text-muted-foreground text-sm">
        {model.length > 0 ? `${type}, ${whenOf(item)}` : whenOf(item)}
      </div>
    </>
  );
}

function SweepRow({ item }: { item: ListedSweep }) {
  const { outcome } = item;
  if (outcome.kind !== "ok") {
    return (
      <Tr className="relative">
        <Td>
          <SweepCell item={item} />
        </Td>
        <Td colSpan={7}>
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
      <Td>
        <SweepCell item={item} />
      </Td>
      <Td className={numberCell}>{headline.setups}</Td>
      <Td>
        {best === undefined ? (
          <span className="text-muted-foreground">No setups ranked</span>
        ) : (
          <>
            {best.name}
            {best.detail.length > 0 ? (
              <div className="text-muted-foreground text-sm">{best.detail}</div>
            ) : null}
          </>
        )}
      </Td>
      <Td>
        <div className="flex items-center gap-2">
          <span className="w-16 flex-none whitespace-nowrap tabular-nums">
            {passedText(headline, item.unmeasured)}
          </span>
          {item.unmeasured.length === 0 ? (
            <RowBar max={headline.setups} value={headline.passedHard} />
          ) : (
            <span className="text-muted-foreground text-sm">
              {unmeasuredText(item.unmeasured)}
            </span>
          )}
        </div>
      </Td>
      <Td className={numberCell}>
        {headline.bestCounted === null
          ? "—"
          : formatPerItem(headline.bestCounted)}
      </Td>
      <Td className={numberCell}>{formatScore(headline.bestRubric)}</Td>
      <Td className={numberCell}>{formatHours(headline.hours)}</Td>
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

const tableTip =
  "Failures per item and the quality score are the best setup's own. A setup can rank first and still fail a must-pass check, and a sweep that sends no chat does not measure every one. Cost is what the judge and the simulated user cost. A sweep that ran on a Claude plan shows it at API prices, which you did not pay unless usage credits are on.";

const sweepsPerPage = 5;

/** What an arrow with no page to go to looks like. */
const noPage = {
  "aria-disabled": true,
  className: "pointer-events-none opacity-50",
  tabIndex: -1,
} as const;

function TablePages({
  page,
  pages,
  query,
}: {
  page: number;
  pages: number;
  query: Record<string, string>;
}) {
  const hrefOf = (number: number) => {
    const params = new URLSearchParams(query);
    if (number > 1) {
      params.set("page", String(number));
    }
    const text = params.toString();
    return text.length === 0 ? "/" : `/?${text}`;
  };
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

/** Which sweeps the table shows, such as "1–5 of 17". Nothing when it shows them all. */
function shownNote(
  start: number,
  shown: number,
  matching: number,
  total: number
): string | undefined {
  if (shown === total) {
    return;
  }
  const range =
    shown === matching ? `${shown}` : `${start + 1}–${start + shown}`;
  return matching === total || shown === matching
    ? `${range} of ${total}`
    : `${range} of ${matching} that match`;
}

/** Every sweep the filters leave, newest first, one row each and five to a page. */
export function AllSweepsTable({
  items,
  page: asked,
  query,
  total,
}: {
  items: readonly ListedSweep[];
  /** The page in the address. */
  page?: string;
  /** The rest of the address, which a page link keeps. */
  query: Record<string, string>;
  /** How many sweeps there are before the filters. */
  total: number;
}) {
  const {
    items: rows,
    page,
    pages,
    start,
  } = pageOf(items, asked, sweepsPerPage);
  return (
    <Panel
      note={shownNote(start, rows.length, items.length, total)}
      tip={{ content: tableTip, label: "About this table" }}
      title="All sweeps"
    >
      {items.length === 0 ? (
        <p className="text-muted-foreground">No sweep matches these filters.</p>
      ) : (
        <DataTable minWidth={960}>
          <THead>
            <Tr className="hover:bg-transparent">
              <Th scope="col">Sweep</Th>
              <Th className="text-right" scope="col">
                Setups
              </Th>
              <Th scope="col">Best setup</Th>
              <Th scope="col">Pass every must-pass check</Th>
              <Th className="text-right" scope="col">
                Failures per item
              </Th>
              <Th className="text-right" scope="col">
                Quality score
              </Th>
              <Th className="text-right" scope="col">
                Run time
              </Th>
              <Th className="text-right" scope="col">
                Cost
              </Th>
            </Tr>
          </THead>
          <TBody>
            {rows.map((item) => (
              <SweepRow item={item} key={item.id} />
            ))}
          </TBody>
        </DataTable>
      )}
      {pages > 1 ? (
        <TablePages page={page} pages={pages} query={query} />
      ) : null}
    </Panel>
  );
}
