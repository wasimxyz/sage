import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

/** The chevron a fold's trigger shows. It turns when the fold opens. */
export function FoldChevron({ className }: { className?: string }) {
  return (
    <ChevronRightIcon
      aria-hidden="true"
      className={cn(
        "size-3.5 flex-none transition-transform group-data-[panel-open]/fold:rotate-90",
        className
      )}
    />
  );
}

/** A block folded away until you open it, in a bordered box. */
export function Folded({
  children,
  defaultOpen = false,
  summary,
}: {
  children: ReactNode;
  defaultOpen?: boolean;
  summary: ReactNode;
}) {
  return (
    <Collapsible
      className="border-border rounded-lg border"
      defaultOpen={defaultOpen}
    >
      <CollapsibleTrigger className="group/fold text-muted-foreground hover:text-foreground flex w-full items-center gap-1.5 px-3 py-2 text-left text-xs font-medium">
        <FoldChevron />
        {summary}
      </CollapsibleTrigger>
      <CollapsibleContent className="border-border flex flex-col gap-3 border-t px-3 py-3">
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}
