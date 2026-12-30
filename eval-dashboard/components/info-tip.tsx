"use client";

import { CircleQuestionMarkIcon } from "lucide-react";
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

/** A button with a help text. It opens on hover and focus, and a tap opens and closes it on a touch screen. */
function TipButton({
  children,
  className,
  content,
  label,
  popupClassName,
  side,
}: {
  children: ReactNode;
  className?: string;
  content: ReactNode;
  /** The button's name for a screen reader, when its own text does not say enough. */
  label?: string;
  popupClassName?: string;
  side: "bottom" | "left" | "right" | "top";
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
        className={cn("cursor-help", className)}
        onClick={handleClick}
        onPointerDown={handlePointerDown}
        type="button"
      >
        {children}
      </TooltipTrigger>
      <TooltipContent
        className={cn(
          "block max-w-60 text-left font-normal tracking-normal whitespace-normal",
          popupClassName
        )}
        side={side}
        sideOffset={8}
      >
        {content}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * The small "?" button that opens a help text. `label` names the button for a
 * screen reader, such as "About this sweep". Put it right after the label it
 * explains: it brings its own 8px gap.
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
  return (
    <TipButton
      className={cn(
        "text-muted-foreground border-faint/60 bg-card hover:text-foreground ml-2 inline-flex size-4 flex-none items-center justify-center rounded-full border p-0 align-middle text-xs leading-none font-semibold",
        className
      )}
      content={children}
      label={label}
      side={side}
    >
      ?
    </TipButton>
  );
}

/**
 * A column heading with a "?" and a help text that opens when you hover
 * anywhere on the heading. Put it in a `Th` with no padding, which it fills. In
 * a column of numbers, `end` puts the "?" first, so the name stays over the
 * numbers' edge.
 */
export function InfoHead({
  children,
  content,
  end = false,
}: {
  children: ReactNode;
  content: ReactNode;
  end?: boolean;
}) {
  return (
    <TipButton
      className={cn(
        "hover:text-foreground flex h-10 w-full items-center gap-1 px-3 whitespace-nowrap",
        end && "flex-row-reverse"
      )}
      content={content}
      popupClassName="max-w-48 px-2 py-1"
      side="top"
    >
      {children}
      <CircleQuestionMarkIcon
        aria-hidden="true"
        className="text-faint size-3.5 flex-none"
      />
    </TipButton>
  );
}
