import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";

// The table parts the pages share. A table sits in a box that scrolls sideways,
// so a wide table never pushes the page wider than a phone.

/**
 * A table in a box that scrolls sideways. `minWidth` is the width below which it
 * scrolls. The box is `relative` so it also clips the screen-reader text in the
 * cells, which is absolutely positioned and would widen the page.
 */
export function DataTable({
  children,
  className,
  minWidth,
  ...props
}: ComponentProps<"table"> & { minWidth: number }) {
  return (
    <div className="relative overflow-x-auto">
      <table
        className={cn("w-full border-collapse text-[13px]", className)}
        style={{ minWidth }}
        {...props}
      >
        {children}
      </table>
    </div>
  );
}

/** A column heading: 12px, muted. */
export function Th({ className, ...props }: ComponentProps<"th">) {
  return (
    <th
      className={cn(
        "text-muted-foreground px-1.5 py-2 text-left text-xs font-medium",
        className
      )}
      {...props}
    />
  );
}

/** A row with a rule above it, and a hover colour. */
export function Tr({ className, ...props }: ComponentProps<"tr">) {
  return (
    <tr
      className={cn("border-line hover:bg-row-hover border-t", className)}
      {...props}
    />
  );
}

/** A cell with the padding the design uses. */
export function Td({ className, ...props }: ComponentProps<"td">) {
  return <td className={cn("px-1.5 py-2.5", className)} {...props} />;
}

/** Padding for the first and last cell of a row, which line up with the panel's header. */
export const firstCell = "pl-[22px]";
export const lastCell = "pr-[22px]";
