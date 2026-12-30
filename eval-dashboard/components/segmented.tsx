import Link from "next/link";
import type { ReactNode } from "react";

import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

// The one tab style: shadcn tabs whose state lives in the address, so each tab
// is a link.

export interface SegmentedLinkItem {
  /** A number shown after the label, such as how many rows the tab holds. */
  count?: number;
  href: string;
  key: string;
  label: ReactNode;
}

/** A row of tabs where one is current. `label` names the group for a screen reader. */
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
    <Tabs className="max-w-full" value={active}>
      <TabsList
        aria-label={label}
        className={cn(
          "max-w-full [scrollbar-width:none] justify-start overflow-x-auto overflow-y-hidden",
          className
        )}
      >
        {items.map((item) => (
          <TabsTrigger
            className="flex-none"
            key={item.key}
            nativeButton={false}
            render={<Link href={item.href} scroll={false} />}
            value={item.key}
          >
            {item.label}
            {item.count === undefined ? null : (
              <span className="text-muted-foreground font-normal tabular-nums">
                {item.count}
              </span>
            )}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
