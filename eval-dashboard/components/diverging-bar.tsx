import { pictureProps } from "@/lib/picture-props.ts";
import { cn } from "@/lib/utils";

/**
 * A bar that grows left or right from a centre line, for a change between two
 * numbers. `value` is the change, and `range` is the largest change the chart
 * shows, so `value` of `range` fills half the track. By default a positive
 * change is bad (the failure rate went up) and draws red to the right, and a
 * negative change draws blue to the left. Set `positiveIs="better"` when more is
 * good, such as a rubric score.
 */
export function DivergingBar({
  className,
  label,
  positiveIs = "worse",
  range,
  value,
}: {
  className?: string;
  label?: string;
  positiveIs?: "better" | "worse";
  range: number;
  value: number;
}) {
  const half = range <= 0 ? 0 : Math.min(50, (Math.abs(value) / range) * 50);
  const rightward = value > 0;
  const better = positiveIs === "better" ? value > 0 : value < 0;
  return (
    <span
      className={cn("relative block h-3.5", className)}
      {...pictureProps(label)}
    >
      <span className="bg-border absolute -top-1.5 -bottom-1.5 left-1/2 block w-px" />
      {value === 0 ? null : (
        <span
          className={cn(
            "absolute top-0 block h-3.5 rounded-[3px]",
            better ? "bg-better" : "bg-worse"
          )}
          style={{
            left: rightward ? "50%" : `${50 - half}%`,
            width: `${half}%`,
          }}
        />
      )}
    </span>
  );
}
