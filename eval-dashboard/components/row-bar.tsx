import { cn } from "@/lib/utils";

const toneClass = {
  /** Any amount that is not a failure rate, such as a quality score. */
  amount: "bg-muted-foreground",
  /** How often something fails. */
  rate: "bg-bar",
} as const;

export type RowBarTone = keyof typeof toneClass;

function percent(value: number, max: number): number {
  if (max <= 0 || Number.isNaN(value)) {
    return 0;
  }
  return Math.min(100, Math.max(0, (value / max) * 100));
}

/**
 * The bar for a number in a row: an 8px track, and an optional tick for the
 * value to compare it with. The fill is `value` out of `max`. It is a picture
 * of a number the page also prints, so it is hidden from a screen reader.
 */
export function RowBar({
  className,
  max = 1,
  tick,
  tone = "amount",
  value,
}: {
  className?: string;
  max?: number;
  /** A reference value on the same scale, drawn as a 2px line. */
  tick?: number;
  tone?: RowBarTone;
  value: number;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn("relative block h-4 min-w-0 flex-1", className)}
    >
      <span className="bg-muted absolute inset-x-0 top-1 h-2 overflow-hidden rounded-sm">
        <span
          className={cn("block h-full rounded-sm", toneClass[tone])}
          style={{ width: `${percent(value, max)}%` }}
        />
      </span>
      {tick === undefined ? null : (
        <span
          className="bg-foreground absolute top-0 h-4 w-0.5"
          style={{ left: `calc((100% - 2px) * ${percent(tick, max) / 100})` }}
        />
      )}
    </span>
  );
}
