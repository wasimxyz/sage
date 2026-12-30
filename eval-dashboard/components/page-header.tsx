import Link from "next/link";
import { Fragment, type ReactNode } from "react";

import { InfoTip } from "@/components/info-tip";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";

export interface Crumb {
  /** Leave it out for the page you are on, or for a page that would lead back here. */
  href?: string;
  label: string;
}

/**
 * Puts a page's breadcrumbs in the layout's top row, right of the sidebar
 * button. It is placed against `SidebarInset`, so nothing between the two may
 * be positioned.
 */
export const topRowClass =
  "absolute top-0 right-4 left-14 flex h-14 items-center";

/** The trail in the top row. A crumb with no link is plain text. */
function Crumbs({ crumbs }: { crumbs: readonly Crumb[] }) {
  return (
    <Breadcrumb className={topRowClass}>
      <BreadcrumbList className="min-w-0 flex-nowrap gap-2">
        {crumbs.map((crumb, index) => (
          <Fragment key={`${crumb.href ?? ""}${crumb.label}`}>
            {index > 0 ? <BreadcrumbSeparator>/</BreadcrumbSeparator> : null}
            <BreadcrumbItem className="min-w-0">
              {crumb.href === undefined ? (
                <BreadcrumbPage className="text-muted-foreground truncate">
                  {crumb.label}
                </BreadcrumbPage>
              ) : (
                <BreadcrumbLink
                  className="truncate"
                  render={<Link href={crumb.href} />}
                >
                  {crumb.label}
                </BreadcrumbLink>
              )}
            </BreadcrumbItem>
          </Fragment>
        ))}
      </BreadcrumbList>
    </Breadcrumb>
  );
}

/** Facts on one line, joined with " · ". A fact that is `false` or `null` is left out. */
export function Facts({ facts }: { facts: readonly ReactNode[] }) {
  const shown = facts.filter(
    (fact) => fact !== null && fact !== undefined && fact !== false
  );
  return shown.map((fact, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: facts have no id, and their order never changes
    <Fragment key={index}>
      {index > 0 ? " · " : null}
      {fact}
    </Fragment>
  ));
}

/**
 * The head of a page: the title and one line of facts, with the page's actions
 * on the right. The breadcrumb trail goes in the top row, beside the sidebar
 * button.
 */
export function PageHeader({
  actions,
  crumbs = [],
  facts = [],
  factsTip,
  tip,
  title,
}: {
  /** The page's own buttons, 40px high. */
  actions?: ReactNode;
  crumbs?: readonly Crumb[];
  /** What the page is about in a few words each, joined with " · ". */
  facts?: readonly ReactNode[];
  /** A help tip after the last fact. */
  factsTip?: { content: ReactNode; label: string };
  tip?: { content: ReactNode; label: string };
  title: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4">
      {/* The title stays at the top, level with the sidebar's first item, even beside taller buttons. Its line is 36px, as tall as that item. */}
      <div className="flex min-w-0 flex-col gap-1 self-start">
        {crumbs.length === 0 ? null : <Crumbs crumbs={crumbs} />}
        <div className="flex items-center">
          <h1 className="min-w-0 text-2xl leading-9 font-semibold break-words">
            {title}
          </h1>
          {tip === undefined ? null : (
            <InfoTip label={tip.label}>{tip.content}</InfoTip>
          )}
        </div>
        {facts.length === 0 ? null : (
          <p className="text-muted-foreground text-sm">
            <Facts facts={facts} />
            {factsTip === undefined ? null : (
              <InfoTip label={factsTip.label}>{factsTip.content}</InfoTip>
            )}
          </p>
        )}
      </div>
      {actions === undefined ? null : (
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      )}
    </header>
  );
}
