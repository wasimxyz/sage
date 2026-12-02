"use client";

import {
  type PointerEvent,
  type ReactNode,
  useCallback,
  useState,
} from "react";

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/**
 * A row that shows a reason on hover, on focus, and on a tap. A rubric row uses
 * it for the judge's reason. A row with no reason is plain text.
 */
export function ReasonTip({
  children,
  className,
  reason,
}: {
  children: ReactNode;
  className?: string;
  reason: string;
}) {
  const [open, setOpen] = useState(false);
  const [touched, setTouched] = useState(false);
  const handlePointerDown = useCallback((event: PointerEvent) => {
    setTouched(event.pointerType === "touch");
  }, []);
  const handleClick = useCallback(() => {
    if (touched) {
      setOpen((current) => !current);
    }
  }, [touched]);
  if (reason.length === 0) {
    return <div className={className}>{children}</div>;
  }
  return (
    <Tooltip onOpenChange={setOpen} open={open}>
      <TooltipTrigger
        className={cn(
          "hover:bg-row-hover w-full rounded-md text-left",
          className
        )}
        onClick={handleClick}
        onPointerDown={handlePointerDown}
        type="button"
      >
        {children}
      </TooltipTrigger>
      <TooltipContent
        className="block w-[264px] max-w-[264px] rounded-lg px-3 py-2.5 text-left text-[13px] leading-[1.45] font-normal tracking-normal whitespace-normal"
        side="bottom"
        sideOffset={6}
      >
        {reason}
      </TooltipContent>
    </Tooltip>
  );
}
