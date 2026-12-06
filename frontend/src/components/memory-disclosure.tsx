import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  collapsibleHeightMotion,
} from "@/components/ui/collapsible";

/** A closed section with a count in its title, such as "Hidden lines (2)". */
export function Disclosure({
  children,
  count,
  title,
}: {
  children: ReactNode;
  count: number;
  title: string;
}) {
  return (
    <Collapsible className="flex flex-col gap-1">
      <CollapsibleTrigger className="group/disclosure text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 flex w-fit cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm outline-none focus-visible:ring-2">
        <ChevronRightIcon className="size-3.5 shrink-0 transition-transform group-data-panel-open/disclosure:rotate-90" />
        {title} ({count})
      </CollapsibleTrigger>
      <CollapsibleContent className={collapsibleHeightMotion}>
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}
