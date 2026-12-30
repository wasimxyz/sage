import type { ComponentProps } from "react";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";

// The shadcn table parts the pages share: rows 40px high, 12px at the sides of a
// cell, and a rule between rows. Right-align a column of numbers with
// `numberCell`. The shadcn table sits in a box that scrolls sideways, so a wide
// table never pushes the page wider than a phone.

/**
 * A table that scrolls sideways below `minWidth`. It reaches 12px past the
 * text around it on both sides, the padding of a cell, so its own text lines up
 * with the title above it.
 */
export function DataTable({
  minWidth,
  style,
  ...props
}: ComponentProps<"table"> & { minWidth: number }) {
  return (
    <div className="-mx-3" data-slot="data-table">
      <Table style={{ minWidth, ...style }} {...props} />
    </div>
  );
}

/** The heading rows. */
export function THead(props: ComponentProps<"thead">) {
  return <TableHeader {...props} />;
}

/** The body rows. */
export function TBody(props: ComponentProps<"tbody">) {
  return <TableBody {...props} />;
}

/** A column heading: 12px, muted. */
export function Th({ className, ...props }: ComponentProps<"th">) {
  return (
    <TableHead
      className={cn(
        "text-muted-foreground h-10 px-3 text-sm font-normal whitespace-normal",
        className
      )}
      {...props}
    />
  );
}

/** A row with a rule under it, and a hover colour. */
export function Tr({ className, ...props }: ComponentProps<"tr">) {
  return (
    <TableRow
      className={cn("border-line hover:bg-row-hover", className)}
      {...props}
    />
  );
}

/** A cell with the padding the design uses. Text wraps. */
export function Td({ className, ...props }: ComponentProps<"td">) {
  return (
    <TableCell
      className={cn("h-10 px-3 py-2 whitespace-normal", className)}
      {...props}
    />
  );
}

/** For the heading and the cells of a column of numbers. */
export const numberCell = "text-right tabular-nums";
