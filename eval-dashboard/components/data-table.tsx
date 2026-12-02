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

// The shadcn table parts the pages share, with the sizes the design uses. The
// shadcn table sits in a box that scrolls sideways, so a wide table never
// pushes the page wider than a phone.

/** A table that scrolls sideways below `minWidth`. */
export function DataTable({
  className,
  minWidth,
  style,
  ...props
}: ComponentProps<"table"> & { minWidth: number }) {
  return (
    <Table
      className={cn("text-[13px]", className)}
      style={{ minWidth, ...style }}
      {...props}
    />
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
        "text-muted-foreground h-auto px-1.5 py-2 text-xs font-medium whitespace-normal",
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
      className={cn("px-1.5 py-2.5 whitespace-normal", className)}
      {...props}
    />
  );
}

/** Padding for the first and last cell of a row, which line up with the panel's header. */
export const firstCell = "pl-[22px]";
export const lastCell = "pr-[22px]";
