import type { ReactNode } from "react";

import { seriesColor } from "@/lib/series-color.ts";
import { cn } from "@/lib/utils";

const toneClass = {
  default: "bg-card text-subtle-foreground border-border",
  fail: "bg-fail-soft text-fail-strong border-fail-line",
  pass: "bg-pass-soft text-pass border-transparent",
  warn: "bg-warn-soft text-warn border-warn-line",
} as const;

export type ChipTone = keyof typeof toneClass;

/** A small coloured dot. `colorIndex` is a 0-based series colour. */
export function SeriesDot({
  className,
  colorIndex,
}: {
  className?: string;
  colorIndex: number;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn("inline-block size-2 flex-none rounded-full", className)}
      style={{ background: seriesColor(colorIndex) }}
    />
  );
}

/** A rounded-full pill for one setting, with an optional coloured dot. */
export function Chip({
  children,
  className,
  colorIndex,
  tone = "default",
}: {
  children: ReactNode;
  className?: string;
  /** A 0-based series colour for the dot. Leave it out for no dot. */
  colorIndex?: number;
  tone?: ChipTone;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-[3px] text-xs leading-[1.35] whitespace-nowrap",
        toneClass[tone],
        className
      )}
    >
      {colorIndex === undefined ? null : <SeriesDot colorIndex={colorIndex} />}
      {children}
    </span>
  );
}
