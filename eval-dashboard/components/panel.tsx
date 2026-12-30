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
 * A shadcn card for one section of a page: 24px of padding, and 16px between
 * its blocks. The header holds the section's name, an optional help tip, a
 * muted note, and a slot on the right for a legend or a control.
 */
export function Panel({
  children,
  className,
  contentClassName,
  id: sectionId,
  note,
  right,
  tip,
  title,
}: {
  children: ReactNode;
  className?: string;
  /** For the body, when it has to grow to the height of the card. */
  contentClassName?: string;
  /** An id for the section, so a link can jump to it. */
  id?: string;
  /** Muted text after the name, such as how many rows the card holds. */
  note?: ReactNode;
  right?: ReactNode;
  tip?: { content: ReactNode; label: string };
  title?: ReactNode;
}) {
  const id = useId();
  const hasHeader = title !== undefined || right !== undefined;
  return (
    <Card
      aria-labelledby={title === undefined ? undefined : id}
      className={cn("min-w-0 scroll-mt-6 gap-4", className)}
      id={sectionId}
      role="region"
    >
      {hasHeader ? (
        <CardHeader className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          {title === undefined ? null : (
            <CardTitle className="flex min-w-0 flex-wrap items-center gap-x-2">
              <span className="flex items-center">
                <h2 className="text-base font-semibold" id={id}>
                  {title}
                </h2>
                {tip === undefined ? null : (
                  <InfoTip label={tip.label}>{tip.content}</InfoTip>
                )}
              </span>
              {note === undefined ? null : (
                <span className="text-muted-foreground text-sm font-normal">
                  {note}
                </span>
              )}
            </CardTitle>
          )}
          {right === undefined ? null : (
            <CardAction className="max-w-full">{right}</CardAction>
          )}
        </CardHeader>
      ) : null}
      <CardContent
        className={cn("flex min-w-0 flex-col gap-4", contentClassName)}
      >
        {children}
      </CardContent>
    </Card>
  );
}

/**
 * Cards side by side in equal columns. They wrap when a column would be
 * narrower than 480px, or 320px in a row of three. Each card keeps its own
 * height, unless `stretch` says that its content can grow. A row whose cards
 * all had nothing to show takes no space.
 */
export function PanelRow({
  children,
  columns = 2,
  stretch = false,
}: {
  children: ReactNode;
  columns?: 2 | 3;
  stretch?: boolean;
}) {
  return (
    <div
      className={cn(
        "grid gap-6 empty:hidden",
        columns === 2
          ? "grid-cols-[repeat(auto-fit,minmax(min(480px,100%),1fr))]"
          : "grid-cols-[repeat(auto-fit,minmax(min(320px,100%),1fr))]",
        stretch ? "items-stretch" : "items-start"
      )}
    >
      {children}
    </div>
  );
}
