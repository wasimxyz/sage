import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

/**
 * The one expander: the whole row is a button, with a chevron on the left that
 * turns when it opens. The row is 32px high. With `tall` it is
 * 40px, and grows when its text wraps.
 */
export function Folded({
  children,
  className,
  contentClassName,
  defaultOpen = false,
  summary,
  tall = false,
}: {
  children: ReactNode;
  className?: string;
  contentClassName?: string;
  defaultOpen?: boolean;
  /** What the row says. It fills the row after the chevron. */
  summary: ReactNode;
  tall?: boolean;
}) {
  return (
    <Collapsible className={cn("min-w-0", className)} defaultOpen={defaultOpen}>
      <CollapsibleTrigger
        className={cn(
          "group/fold hover:bg-row-hover focus-visible:ring-ring/50 flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg text-left text-sm font-semibold outline-none focus-visible:ring-3",
          tall ? "min-h-10" : "h-8"
        )}
      >
        <ChevronRightIcon
          aria-hidden="true"
          className="size-4 flex-none transition-transform group-data-[panel-open]/fold:rotate-90"
        />
        {summary}
      </CollapsibleTrigger>
      <CollapsibleContent
        className={cn("flex flex-col gap-4 pt-4", contentClassName)}
      >
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}
