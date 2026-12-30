import { topRowClass } from "@/components/page-header";
import { Skeleton } from "@/components/ui/skeleton";

/** The head of a page while it loads, at the heights `PageHeader` draws. */
export function HeaderSkeleton({
  actions = false,
  crumbs = false,
}: {
  /** The page has buttons on the right. */
  actions?: boolean;
  /** The page has a breadcrumb trail. */
  crumbs?: boolean;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="flex min-w-0 flex-col gap-2 self-start">
        {crumbs ? (
          <div className={topRowClass}>
            <Skeleton className="h-4 w-48" />
          </div>
        ) : null}
        <Skeleton className="h-9 w-56" />
        <Skeleton className="h-4 w-96 max-w-full" />
      </div>
      {actions ? <Skeleton className="h-10 w-48" /> : null}
    </div>
  );
}

/** One card while it loads. Pass its height. */
export function CardSkeleton({ className }: { className: string }) {
  return <Skeleton className={`min-w-0 rounded-xl ${className}`} />;
}
