import type { ReactNode } from "react";

import { InfoTip } from "@/components/info-tip";
import { type Crumb, SetCrumbs } from "@/components/page-crumbs";
import { cn } from "@/lib/utils";

export type { Crumb } from "@/components/page-crumbs";

/**
 * The head of a page: it hands its breadcrumb trail to the top bar, and shows the title with an optional help tip,
 * chips, a row of facts, and the page's actions on the right.
 */
export function PageHeader({
  actions,
  chips,
  compact = false,
  crumbs = [],
  meta,
  tip,
  title,
}: {
  actions?: ReactNode;
  /** Small pills under the title, such as a setup's settings. */
  chips?: ReactNode;
  /** A 24px title, for a page named by an id the reader looks at all day, such as an item. */
  compact?: boolean;
  crumbs?: readonly Crumb[];
  /** A row of facts under the title. */
  meta?: ReactNode;
  tip?: { content: ReactNode; label: string };
  title: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        <SetCrumbs
          crumbs={
            crumbs.length > 0 || typeof title !== "string"
              ? crumbs
              : [{ label: title }]
          }
        />
        <div className="flex items-center">
          <h1
            className={cn(
              "leading-tight font-semibold tracking-[-0.015em]",
              compact ? "text-2xl" : "text-[28px]"
            )}
          >
            {title}
          </h1>
          {tip === undefined ? null : (
            <InfoTip label={tip.label}>{tip.content}</InfoTip>
          )}
        </div>
        {chips === undefined ? null : (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {chips}
          </div>
        )}
        {meta === undefined ? null : (
          <div className="text-muted-foreground mt-2.5 flex flex-wrap items-center gap-x-5 gap-y-1 text-[13px]">
            {meta}
          </div>
        )}
      </div>
      {actions === undefined ? null : (
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      )}
    </header>
  );
}

/** One fact in a page header's meta row: a bold value, then its name. */
export function MetaItem({
  children,
  label,
  tip,
}: {
  children: ReactNode;
  label: string;
  tip?: { content: ReactNode; label: string };
}) {
  return (
    <span className="inline-flex items-center gap-1">
      <b className="text-foreground font-semibold">{children}</b> {label}
      {tip === undefined ? null : (
        <InfoTip label={tip.label}>{tip.content}</InfoTip>
      )}
    </span>
  );
}
