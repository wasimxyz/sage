import Link from "next/link";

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
import { SegmentedLinks } from "@/components/segmented";
import { UnmarkButton } from "@/components/training-buttons";
import {
  type MarkCounts,
  type MarkTab,
  markTabLabel,
  markTabs,
} from "@/lib/reports/training.ts";
import type { MarkRow } from "@/lib/reports/training-view.ts";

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
  canMark,
  counts,
  rows,
  tab,
}: {
  counts: MarkCounts;
  /** Marks change only under `next dev`. Anywhere else the list can only be read. */
  canMark: boolean;
  rows: readonly MarkRow[];
  tab: MarkTab;
}) {
  return (
    <Panel
      right={
        <SegmentedLinks
          active={tab}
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
        <p className="text-muted-foreground">{emptyText[tab]}</p>
      ) : (
        <DataTable minWidth={860}>
          <THead>
            <Tr className="hover:bg-transparent">
              <Th>Type</Th>
              <Th>Item</Th>
              <Th>Kind</Th>
              <Th>From</Th>
              <Th>Source</Th>
              <Th className="text-right">Quality score</Th>
              {canMark ? (
                <Th>
                  <span className="sr-only">Unmark</span>
                </Th>
              ) : null}
            </Tr>
          </THead>
          <TBody>
            {rows.map((row) => (
              <Tr key={row.id}>
                <Td className="font-semibold">{row.typeLabel}</Td>
                <Td>
                  {row.gone ? (
                    <span className="font-semibold">{row.item}</span>
                  ) : (
                    <Link
                      className="font-semibold underline-offset-4 hover:underline"
                      href={row.href}
                    >
                      {row.item}
                    </Link>
                  )}
                  <div className="text-muted-foreground text-sm">
                    {row.gone
                      ? "The report no longer holds this reply"
                      : row.person}
                  </div>
                </Td>
                <Td>{row.kind}</Td>
                <Td>{row.from}</Td>
                <Td>{row.source}</Td>
                <Td className={numberCell}>{row.rubric}</Td>
                {canMark ? (
                  <Td className="py-1 text-right">
                    <UnmarkButton id={row.id} />
                  </Td>
                ) : null}
              </Tr>
            ))}
          </TBody>
        </DataTable>
      )}
    </Panel>
  );
}
