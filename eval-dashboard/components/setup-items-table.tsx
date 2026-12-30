"use client";

import Link from "next/link";

import { Chip } from "@/components/chip";
import { DataTable, TBody, Td, THead, Th, Tr } from "@/components/data-table";
import { useShortList } from "@/components/short-list";
import { expectLabel } from "@/lib/reports/item-view.ts";
import type { ItemRow } from "@/lib/reports/setup-view.ts";

/** How many items show before "Show all". */
const shortTable = 20;

/** Every item of a setup, for the "Every item" view of its failures. */
export function SetupItemsTable({ rows }: { rows: readonly ItemRow[] }) {
  const { button, shown } = useShortList(rows, shortTable);
  return (
    <>
      <DataTable minWidth={640}>
        <THead>
          <Tr className="hover:bg-transparent">
            <Th scope="col">Item</Th>
            <Th scope="col">Kind</Th>
            <Th scope="col">Failed checks</Th>
            <Th scope="col">Graded</Th>
          </Tr>
        </THead>
        <TBody>
          {shown.map((row) => (
            <Tr key={row.key}>
              <Td>
                <Link
                  className="underline-offset-4 hover:underline"
                  href={row.href}
                >
                  <span className="font-semibold">{row.title}</span>
                  <span className="text-muted-foreground">
                    {" "}
                    · {row.person}
                    {row.repeat > 1 ? ` · repeat ${row.repeat}` : ""}
                  </span>
                </Link>
              </Td>
              <Td>{expectLabel(row.kind)}</Td>
              <Td className={row.failed > 0 ? "" : "text-muted-foreground"}>
                {row.failed > 0 ? `${row.failed} failed` : "None"}
              </Td>
              <Td>
                {row.status === "graded" ? (
                  <span className="text-muted-foreground">Graded</span>
                ) : (
                  <Chip tone="warn">Not graded</Chip>
                )}
              </Td>
            </Tr>
          ))}
        </TBody>
      </DataTable>
      {button}
    </>
  );
}
