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

/** The trail above a page's title. A crumb with no link is plain text. */
function Crumbs({ crumbs }: { crumbs: readonly Crumb[] }) {
  return (
    <Breadcrumb>
      <BreadcrumbList className="gap-1 text-xs sm:gap-1">
        {crumbs.map((crumb, index) => (
          <Fragment key={`${crumb.href ?? ""}${crumb.label}`}>
            {index > 0 ? <BreadcrumbSeparator>/</BreadcrumbSeparator> : null}
            <BreadcrumbItem>
              {crumb.href === undefined ? (
                <BreadcrumbPage className="text-muted-foreground">
                  {crumb.label}
                </BreadcrumbPage>
              ) : (
                <BreadcrumbLink render={<Link href={crumb.href} />}>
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
 * The head of a page: the breadcrumb trail, the title, and one line of facts,
 * with the page's actions on the right.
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
      <div className="flex min-w-0 flex-col gap-1">
        {crumbs.length === 0 ? null : <Crumbs crumbs={crumbs} />}
        <div className="flex items-center">
          <h1 className="min-w-0 text-3xl font-semibold break-words">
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
