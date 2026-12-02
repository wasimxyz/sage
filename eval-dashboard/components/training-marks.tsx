import Link from "next/link";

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
import { Panel } from "@/components/panel";
import { SegmentedLinks } from "@/components/segmented";
import { UnmarkButton } from "@/components/training-buttons";
import {
  type MarkCounts,
  type MarkTab,
  type MarkType,
  markTabLabel,
  markTabs,
} from "@/lib/reports/training.ts";
import type { MarkRow } from "@/lib/reports/training-view.ts";
import { cn } from "@/lib/utils";

const swatch: Record<MarkType, string> = {
  bad: "bg-series-2",
  good: "bg-series-3",
  pair: "bg-series-1",
};

function tabHref(tab: MarkTab): string {
  return tab === "all" ? "/training" : `/training?type=${tab}`;
}

function countOf(counts: MarkCounts, tab: MarkTab): number {
  return tab === "all" ? counts.total : counts[tab];
}

const emptyText: Record<MarkTab, string> = {
  all: "Nothing is marked yet. Open a reply in the reader and use “Use for fine-tuning”, or save a pair in compare.",
  bad: "No reply is marked as a bad example.",
  good: "No reply is marked as a good example.",
  pair: "No pair is saved.",
};

/** Every marked reply, with the type tabs, a link to read each one in the reader, and a way to unmark it. */
export function MarksPanel({
  counts,
  disabledReason,
  rows,
  tab,
}: {
  counts: MarkCounts;
  /** Why Unmark is off, such as when the dashboard is not running under make eval-dashboard-dev. */
  disabledReason?: string;
  rows: readonly MarkRow[];
  tab: MarkTab;
}) {
  return (
    <Panel
      flush
      right={
        <SegmentedLinks
          active={tab}
          className="mr-[22px]"
          items={markTabs.map((key) => ({
            count: countOf(counts, key),
            href: tabHref(key),
            key,
            label: markTabLabel[key],
          }))}
          label="Type"
        />
      }
      title="Marked replies"
    >
      {rows.length === 0 ? (
        <p className="text-muted-foreground px-[22px] pb-4 text-[13px]">
          {emptyText[tab]}
        </p>
      ) : (
        <DataTable minWidth={860}>
          <THead>
            <Tr className="hover:bg-transparent">
              <Th className={cn(firstCell, "w-[100px]")}>Type</Th>
              <Th>Item</Th>
              <Th>Kind</Th>
              <Th>From</Th>
              <Th>Source</Th>
              <Th className="text-right">Rubric</Th>
              <Th className={lastCell}>
                <span className="sr-only">Unmark</span>
              </Th>
            </Tr>
          </THead>
          <TBody>
            {rows.map((row) => (
              <Tr key={row.id}>
                <Td className={cn(firstCell, "py-2.5")}>
                  <span className="inline-flex items-center gap-1.5 font-semibold">
                    <span
                      aria-hidden="true"
                      className={cn("size-2.5 rounded-[3px]", swatch[row.type])}
                    />
                    {row.typeLabel}
                  </span>
                </Td>
                <Td>
                  {row.gone ? (
                    <span className="font-semibold">{row.item}</span>
                  ) : (
                    <Link
                      className="hover:text-ring font-semibold"
                      href={row.href}
                    >
                      {row.item}
                    </Link>
                  )}
                  <div className="text-faint text-xs">
                    {row.gone
                      ? "The report no longer holds this reply"
                      : row.person}
                  </div>
                </Td>
                <Td className="text-subtle-foreground">{row.kind}</Td>
                <Td className="text-subtle-foreground">{row.from}</Td>
                <Td className="text-subtle-foreground">{row.source}</Td>
                <Td className="text-right tabular-nums">{row.rubric}</Td>
                <Td className={cn("text-right", lastCell)}>
                  <UnmarkButton disabledReason={disabledReason} id={row.id} />
                </Td>
              </Tr>
            ))}
          </TBody>
        </DataTable>
      )}
    </Panel>
  );
}
