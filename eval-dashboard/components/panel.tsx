import { type ReactNode, useId } from "react";

import { InfoTip } from "@/components/info-tip";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { cn } from "@/lib/utils";

/**
 * A shadcn card for one section of a page. The header holds the section's
 * name, an optional help tip, and a slot on the right for a legend or a
 * control. `flush` drops the side padding of the body, so a table can reach
 * the edges.
 */
export function Panel({
  children,
  className,
  flush = false,
  id: sectionId,
  right,
  tip,
  title,
}: {
  children: ReactNode;
  className?: string;
  flush?: boolean;
  /** An id for the section, so a link can jump to it. */
  id?: string;
  right?: ReactNode;
  tip?: { content: ReactNode; label: string };
  title?: ReactNode;
}) {
  const id = useId();
  const hasHeader = title !== undefined || right !== undefined;
  return (
    <Card
      aria-labelledby={title === undefined ? undefined : id}
      className={cn(
        "min-w-0 scroll-mt-16 gap-3 py-5 [--card-spacing:22px]",
        flush && "pb-2",
        className
      )}
      id={sectionId}
      role="region"
    >
      {hasHeader ? (
        <CardHeader className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
          {title === undefined ? (
            <span />
          ) : (
            <CardTitle className="flex items-center">
              <h2 className="text-[17px] leading-snug font-semibold" id={id}>
                {title}
              </h2>
              {tip === undefined ? null : (
                <InfoTip label={tip.label}>{tip.content}</InfoTip>
              )}
            </CardTitle>
          )}
          {right === undefined ? null : (
            <CardAction className="max-w-full">{right}</CardAction>
          )}
        </CardHeader>
      ) : null}
      <CardContent className={cn("min-w-0", flush && "px-0")}>
        {children}
      </CardContent>
    </Card>
  );
}
