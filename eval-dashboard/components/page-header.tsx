import Link from "next/link";
import { Fragment, type ReactNode } from "react";

import { InfoTip } from "@/components/info-tip";
import { cn } from "@/lib/utils";

export interface Crumb {
  /** Leave it out for the page you are on. */
  href?: string;
  label: string;
}

/**
 * The head of a page: a breadcrumb trail, the title with an optional help tip,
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
        {crumbs.length > 0 ? (
          <nav aria-label="Breadcrumb" className="text-faint text-[13px]">
            <ol className="flex flex-wrap items-center gap-x-1.5">
              {crumbs.map((crumb, index) => (
                <Fragment key={crumb.href ?? crumb.label}>
                  {index > 0 ? (
                    <li aria-hidden="true" role="presentation">
                      /
                    </li>
                  ) : null}
                  <li>
                    {crumb.href === undefined ? (
                      <span aria-current="page">{crumb.label}</span>
                    ) : (
                      <Link
                        className="text-muted-foreground hover:text-ring"
                        href={crumb.href}
                      >
                        {crumb.label}
                      </Link>
                    )}
                  </li>
                </Fragment>
              ))}
            </ol>
          </nav>
        ) : null}
        <div className="mt-1.5 flex items-center">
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
