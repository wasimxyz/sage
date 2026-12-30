import { type ReactNode, useId } from "react";

import { InfoTip } from "@/components/info-tip";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/**
 * One section of a page: its heading, and a shadcn card 16px below it with 24px
 * of padding and 16px between its blocks. The heading row holds the section's
 * name, an optional help tip, a muted note, and a slot on the right for a
 * legend or a control. It is as tall as a select, so the cards of a row start
 * level.
 */
export function Panel({
  children,
  contentClassName,
  id: sectionId,
  note,
  right,
  tip,
  title,
}: {
  children: ReactNode;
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
    <section
      aria-labelledby={title === undefined ? undefined : id}
      className="flex min-w-0 scroll-mt-6 flex-col gap-4"
      id={sectionId}
    >
      {hasHeader ? (
        <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-2">
          {title === undefined ? null : (
            <div className="flex min-w-0 flex-wrap items-center gap-x-2">
              <span className="flex min-w-0 items-center">
                <h2 className="min-w-0 text-base font-semibold" id={id}>
                  {title}
                </h2>
                {tip === undefined ? null : (
                  <InfoTip label={tip.label}>{tip.content}</InfoTip>
                )}
              </span>
              {note === undefined ? null : (
                <span className="text-muted-foreground text-sm">{note}</span>
              )}
            </div>
          )}
          {right === undefined ? null : (
            <div className="max-w-full text-sm">{right}</div>
          )}
        </div>
      ) : null}
      <Card className="min-w-0 grow">
        <CardContent
          className={cn(
            // A table's rows bring their own space, so a table at the top or bottom of a card sits 8px from its edge.
            "flex min-w-0 flex-col gap-4 [&>[data-slot=data-table]]:first:-mt-4 [&>[data-slot=data-table]]:last:-mb-4",
            contentClassName
          )}
        >
          {children}
        </CardContent>
      </Card>
    </section>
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
