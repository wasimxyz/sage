import { type ReactNode, useId } from "react";

import { InfoTip } from "@/components/info-tip";
import { cn } from "@/lib/utils";

/**
 * A white card with a 14px corner. The header holds the section's name, an
 * optional help tip, and a slot on the right for a legend or a control.
 * `flush` drops the body padding, so a table can reach the edges.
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
    <section
      aria-labelledby={title === undefined ? undefined : id}
      className={cn(
        "bg-card min-w-0 rounded-xl border",
        flush ? "pt-5 pb-2" : "px-[22px] py-5",
        className
      )}
      id={sectionId}
    >
      {hasHeader ? (
        <div
          className={cn(
            "mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5",
            flush && "px-[22px]"
          )}
        >
          {title === undefined ? (
            <span />
          ) : (
            <div className="flex items-center">
              <h2 className="text-[17px] leading-snug font-semibold" id={id}>
                {title}
              </h2>
              {tip === undefined ? null : (
                <InfoTip label={tip.label}>{tip.content}</InfoTip>
              )}
            </div>
          )}
          {right}
        </div>
      ) : null}
      {children}
    </section>
  );
}
