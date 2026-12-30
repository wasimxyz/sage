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
 * The small "?" button that opens a help text. It opens on hover and focus, and
 * a tap opens and closes it on a touch screen. `label` names the button for a
 * screen reader, such as "About this sweep". Put it right after the label it
 * explains: it brings its own 4px gap.
 */
export function InfoTip({
  children,
  className,
  label,
  side = "bottom",
}: {
  children: ReactNode;
  className?: string;
  label: string;
  side?: "bottom" | "left" | "right" | "top";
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
  return (
    <Tooltip onOpenChange={setOpen} open={open}>
      <TooltipTrigger
        aria-label={label}
        className={cn(
          "text-muted-foreground border-faint/60 bg-card hover:text-foreground ml-1 inline-flex size-4 flex-none cursor-help items-center justify-center rounded-full border p-0 align-middle text-xs leading-none font-semibold",
          className
        )}
        onClick={handleClick}
        onPointerDown={handlePointerDown}
        type="button"
      >
        ?
      </TooltipTrigger>
      <TooltipContent
        className="block w-[264px] max-w-[264px] rounded-lg p-3 text-left text-sm font-normal tracking-normal whitespace-normal"
        side={side}
        sideOffset={8}
      >
        {children}
      </TooltipContent>
    </Tooltip>
  );
}
