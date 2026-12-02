import Link from "next/link";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

// The pill-shaped toggle track from the design. It keeps its state in the
// address, so each choice is a link.

const trackClass = "bg-muted inline-flex max-w-full rounded-[9px] p-[3px]";
const itemClass =
  "text-muted-foreground hover:text-foreground inline-flex h-8 items-center gap-1.5 rounded-[7px] px-2.5 text-xs font-medium whitespace-nowrap sm:px-3 sm:text-[13px]";
const activeClass =
  "bg-card text-foreground shadow-[0_1px_2px_rgba(24,32,27,0.15)]";

export interface SegmentedLinkItem {
  /** A number shown after the label, such as how many rows the tab holds. */
  count?: number;
  href: string;
  key: string;
  label: ReactNode;
}

/** A row of links where one is current. `label` names the group for a screen reader. */
export function SegmentedLinks({
  active,
  className,
  items,
  label,
}: {
  /** The `key` of the current item. */
  active: string;
  className?: string;
  items: readonly SegmentedLinkItem[];
  label: string;
}) {
  return (
    <nav
      aria-label={label}
      className={cn(trackClass, "overflow-x-auto", className)}
    >
      {items.map((item) => (
        <Link
          aria-current={item.key === active ? "true" : undefined}
          className={cn(itemClass, item.key === active && activeClass)}
          href={item.href}
          key={item.key}
          scroll={false}
        >
          {item.label}
          {item.count === undefined ? null : (
            <span className="text-faint font-normal tabular-nums">
              {item.count}
            </span>
          )}
        </Link>
      ))}
    </nav>
  );
}
