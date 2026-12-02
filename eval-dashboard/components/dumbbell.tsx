import { pictureProps } from "@/lib/picture-props.ts";
import { cn } from "@/lib/utils";

const connectorClass = {
  better: "bg-better",
  neutral: "bg-faint/60",
  worse: "bg-worse",
} as const;

export type DumbbellTone = keyof typeof connectorClass;

function at(value: number, min: number, max: number): number {
  if (max <= min) {
    return 0;
  }
  return Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100));
}

/**
 * Two values on one line: a ring and a dot, joined by a line. A rubric score
 * uses it to show a setup (the dot) against the best setup (the ring), and the
 * compare page to show B (the dot) against A (the ring). `tone` colours the
 * line: blue when the dot is better, red when it is worse. Hidden from a screen
 * reader unless `label` says what it shows, because the page prints the numbers.
 */
export function Dumbbell({
  className,
  dot,
  dotClassName,
  label,
  max = 1,
  min = 0,
  ring,
  tone = "neutral",
}: {
  className?: string;
  dot: number;
  /** A background class for the dot. It is the first series colour by default. */
  dotClassName?: string;
  label?: string;
  max?: number;
  min?: number;
  ring: number | null;
  tone?: DumbbellTone;
}) {
  const dotAt = at(dot, min, max);
  const ringAt = ring === null ? null : at(ring, min, max);
  const low = ringAt === null ? dotAt : Math.min(dotAt, ringAt);
  const high = ringAt === null ? dotAt : Math.max(dotAt, ringAt);
  return (
    <span
      className={cn("relative mx-1.5 block h-[18px]", className)}
      {...pictureProps(label)}
    >
      <span className="bg-border absolute top-2 right-0 left-0 block h-0.5" />
      <span
        className={cn("absolute top-2 block h-0.5", connectorClass[tone])}
        style={{ left: `${low}%`, width: `${high - low}%` }}
      />
      {ringAt === null ? null : (
        <span
          className="border-muted-foreground bg-card absolute top-[3px] block size-3 rounded-full border-2"
          style={{ left: `calc(${ringAt}% - 6px)` }}
        />
      )}
      <span
        className={cn(
          "border-card absolute top-[3px] block size-3 rounded-full border-2",
          dotClassName ?? "bg-series-1"
        )}
        style={{ left: `calc(${dotAt}% - 6px)` }}
      />
    </span>
  );
}
