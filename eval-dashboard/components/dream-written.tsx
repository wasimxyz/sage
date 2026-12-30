import { HoverTip } from "@/components/hover-tip";
import {
  dreamKindLabel,
  highlightClaims,
  type WrittenWithClaims,
} from "@/lib/reports/dream-view.ts";
import { cn } from "@/lib/utils";

/** One thing Dream wrote, in the serif face, with the words the source does not support marked: a severe claim in red, any other in orange. */
export function DreamWritten({ claims, written }: WrittenWithClaims) {
  const { segments } = highlightClaims(
    written.text,
    claims.map((entry) => ({ number: entry.number, quote: entry.claim.quote }))
  );
  const severity = new Map(
    claims.map((entry) => [entry.number, entry.claim.severity])
  );
  return (
    <div className="flex flex-col gap-1">
      <div className="text-muted-foreground text-sm">
        {dreamKindLabel(written.itemKind)}
      </div>
      <p className="font-serif text-base leading-[1.6] whitespace-pre-wrap">
        {segments.map((segment) =>
          segment.claim === undefined ? (
            <span key={`at-${segment.start}`}>{segment.text}</span>
          ) : (
            <HoverTip
              content={
                severity.get(segment.claim) === "severe"
                  ? "Severe unsupported claim"
                  : "Unsupported claim"
              }
              key={`at-${segment.start}`}
            >
              <mark
                className={cn(
                  "border-b-2 text-inherit",
                  severity.get(segment.claim) === "severe"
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
    </div>
  );
}
