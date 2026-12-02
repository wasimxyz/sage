"use client";

import Link from "next/link";
import {
  createContext,
  Fragment,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useState,
} from "react";

import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";

// The breadcrumb trail lives in the bar at the top of the app, but each page
// knows its own trail. A page's header hands its trail up through this context.

export interface Crumb {
  /** Leave it out for the page you are on. */
  href?: string;
  label: string;
}

const CrumbsContext = createContext<{
  crumbs: readonly Crumb[];
  setCrumbs: (crumbs: readonly Crumb[]) => void;
} | null>(null);

export function CrumbsProvider({ children }: { children: ReactNode }) {
  const [crumbs, setCrumbs] = useState<readonly Crumb[]>([]);
  return (
    <CrumbsContext.Provider value={{ crumbs, setCrumbs }}>
      {children}
    </CrumbsContext.Provider>
  );
}

/** Puts a page's trail in the top bar while the page is open. */
export function SetCrumbs({ crumbs }: { crumbs: readonly Crumb[] }) {
  const context = useContext(CrumbsContext);
  const key = JSON.stringify(crumbs);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the trail's text is the trigger
  useLayoutEffect(() => {
    context?.setCrumbs(JSON.parse(key) as Crumb[]);
    return () => context?.setCrumbs([]);
  }, [key]);
  return null;
}

/** The shadcn breadcrumb in the top bar: the open page's trail. */
export function HeaderCrumbs() {
  const crumbs = useContext(CrumbsContext)?.crumbs ?? [];
  if (crumbs.length === 0) {
    return null;
  }
  return (
    <Breadcrumb className="min-w-0">
      <BreadcrumbList className="flex-nowrap">
        {crumbs.map((crumb, index) => (
          <Fragment key={`${crumb.href ?? ""}${crumb.label}`}>
            {index > 0 ? <BreadcrumbSeparator /> : null}
            <BreadcrumbItem className="min-w-0">
              {crumb.href === undefined ? (
                <BreadcrumbPage className="truncate">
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
