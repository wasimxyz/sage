import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";

const toneClass = {
  bar: "[&_[data-slot=progress-indicator]]:bg-bar",
  fail: "[&_[data-slot=progress-indicator]]:bg-fail",
  neutral: "[&_[data-slot=progress-indicator]]:bg-muted-foreground",
  pass: "[&_[data-slot=progress-indicator]]:bg-pass",
} as const;

export type MeterTone = keyof typeof toneClass;

function percent(value: number, max: number): number {
  if (max <= 0 || Number.isNaN(value)) {
    return 0;
  }
  return Math.min(100, Math.max(0, (value / max) * 100));
}

/**
 * A shadcn progress bar for a number in a table cell: the fill is `value` out
 * of `max`. The bar is a picture of a number the page also prints, so it is
 * hidden from a screen reader unless `label` describes it.
 */
export function Meter({
  className,
  label,
  max = 1,
  tone = "neutral",
  value,
}: {
  className?: string;
  label?: string;
  max?: number;
  tone?: MeterTone;
  value: number;
}) {
  return (
    <Progress
      aria-hidden={label === undefined ? true : undefined}
      aria-label={label}
      className={cn(
        "block w-[90px] flex-none [&_[data-slot=progress-track]]:h-1.5",
        toneClass[tone],
        className
      )}
      value={percent(value, max)}
    />
  );
}
