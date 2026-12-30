import { HoverTip } from "@/components/hover-tip";
import type { ReplySegment } from "@/lib/reports/item-view.ts";
import { cn } from "@/lib/utils";

/**
 * A reply in the serif face. The words a failed check quotes are marked: a must-pass
 * check in red, any other in orange. Hover a mark for the check's name.
 */
export function ReplyText({
  className,
  segments,
}: {
  className?: string;
  segments: readonly ReplySegment[];
}) {
  return (
    <p
      className={cn(
        "font-serif text-base leading-[1.6] whitespace-pre-wrap",
        className
      )}
    >
      {segments.length === 0 ? (
        <span className="text-muted-foreground font-sans text-sm italic">
          (no text)
        </span>
      ) : null}
      {segments.map((segment) =>
        segment.mark === undefined ? (
          <span key={`at-${segment.start}`}>{segment.text}</span>
        ) : (
          <HoverTip content={segment.mark.label} key={`at-${segment.start}`}>
            <mark
              className={cn(
                "border-b-2 text-inherit",
                segment.mark.severity === "severe"
                  ? "bg-fail-soft border-fail"
                  : "bg-highlight border-highlight-line"
              )}
            >
              {segment.text}
            </mark>
          </HoverTip>
        )
      )}
    </p>
  );
}
