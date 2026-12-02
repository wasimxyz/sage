import { pictureProps } from "@/lib/picture-props.ts";
import { cn } from "@/lib/utils";

const toneClass = {
  bar: "bg-bar",
  fail: "bg-fail",
  neutral: "bg-muted-foreground",
  pass: "bg-pass",
} as const;

export type MeterTone = keyof typeof toneClass;

function percent(value: number, max: number): number {
  if (max <= 0 || Number.isNaN(value)) {
    return 0;
  }
  return Math.min(100, Math.max(0, (value / max) * 100));
}

/**
 * A bar in a track: the fill is `value` out of `max`. `tick` marks another value
 * on the same scale, such as the middle value across a sweep. The bar is a
 * picture of a number the page also prints, so it is hidden from a screen
 * reader unless `label` describes it.
 */
export function Meter({
  className,
  label,
  max = 1,
  size = "sm",
  tick,
  tone = "neutral",
  value,
}: {
  className?: string;
  label?: string;
  max?: number;
  /** `sm` is 6px and round, `lg` is 14px with square-ish ends. */
  size?: "lg" | "sm";
  tick?: number;
  tone?: MeterTone;
  value: number;
}) {
  const round = size === "sm" ? "rounded-full" : "rounded-[3px]";
  return (
    <span
      className={cn(
        "bg-muted relative block overflow-hidden",
        round,
        size === "sm" ? "h-1.5 w-[90px]" : "h-3.5 w-full",
        className
      )}
      {...pictureProps(label)}
    >
      <span
        className={cn(
          "absolute inset-y-0 left-0 block",
          round,
          toneClass[tone]
        )}
        style={{ width: `${percent(value, max)}%` }}
      />
      {tick === undefined ? null : (
        <span
          className="bg-foreground absolute inset-y-0 block w-[3px] rounded-[1px]"
          style={{
            left: `clamp(0px, calc(${percent(tick, max)}% - 1.5px), calc(100% - 3px))`,
          }}
        />
      )}
    </span>
  );
}
