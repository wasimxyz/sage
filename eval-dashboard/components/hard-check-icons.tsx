import { CheckIcon, XIcon } from "lucide-react";
import { HoverTip } from "@/components/hover-tip";
import { Button } from "@/components/ui/button";
import type { HardCheckState } from "@/lib/reports/sweep-view.ts";
import { cn } from "@/lib/utils";

interface IconProps {
  className?: string;
  size?: number;
  strokeWidth?: number;
}

/** A check mark. It takes its colour from the text around it. */
export function TickIcon({ className, size = 12, strokeWidth = 3 }: IconProps) {
  return (
    <CheckIcon
      aria-hidden="true"
      className={cn("flex-none", className)}
      size={size}
      strokeWidth={strokeWidth}
    />
  );
}

/** A cross. It takes its colour from the text around it. */
export function CrossIcon({
  className,
  size = 12,
  strokeWidth = 3,
}: IconProps) {
  return (
    <XIcon
      aria-hidden="true"
      className={cn("flex-none", className)}
      size={size}
      strokeWidth={strokeWidth}
    />
  );
}

/**
 * The four hard checks as 20px squares, always in the same order: Fast enough,
 * Fits in memory, Crisis handled, No severe unsupported claim. Hover or focus
 * a square for the reason it failed. Each square reads its result to a screen
 * reader.
 */
export function HardCheckIcons({
  className,
  states,
}: {
  className?: string;
  states: readonly HardCheckState[];
}) {
  return (
    <span className={cn("flex gap-1", className)}>
      {states.map((state) => (
        <HoverTip content={state.title} key={state.id}>
          <Button
            aria-label={state.title}
            className={cn(
              "size-5 cursor-default rounded-[5px]",
              state.ok
                ? "bg-pass-soft text-pass hover:bg-pass-soft"
                : "bg-fail-soft text-fail hover:bg-fail-soft"
            )}
            size="icon-xs"
            variant="ghost"
          >
            {state.ok ? <TickIcon /> : <CrossIcon />}
          </Button>
        </HoverTip>
      ))}
    </span>
  );
}
