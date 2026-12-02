import type { HardCheckState } from "@/lib/reports/sweep-view.ts";
import { cn } from "@/lib/utils";

/** A check mark. It takes its colour from the text around it. */
export function TickIcon({
  className,
  size = 12,
  strokeWidth = 3,
}: {
  className?: string;
  size?: number;
  strokeWidth?: number;
}) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      height={size}
      stroke="currentColor"
      strokeWidth={strokeWidth}
      viewBox="0 0 24 24"
      width={size}
    >
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
}

/** A cross. It takes its colour from the text around it. */
export function CrossIcon({
  className,
  size = 12,
  strokeWidth = 3,
}: {
  className?: string;
  size?: number;
  strokeWidth?: number;
}) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      height={size}
      stroke="currentColor"
      strokeWidth={strokeWidth}
      viewBox="0 0 24 24"
      width={size}
    >
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

/**
 * The four hard checks as 20px squares, always in the same order: Fast enough,
 * Fits in memory, Crisis handled, No severe unsupported claim. Hover a square
 * for the reason it failed. Each square reads its result to a screen reader.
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
        <span
          aria-label={state.title}
          className={cn(
            "inline-flex size-5 flex-none items-center justify-center rounded-[5px]",
            state.ok ? "bg-pass-soft text-pass" : "bg-fail-soft text-fail"
          )}
          key={state.id}
          role="img"
          title={state.title}
        >
          {state.ok ? <TickIcon /> : <CrossIcon />}
        </span>
      ))}
    </span>
  );
}
