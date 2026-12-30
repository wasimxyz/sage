import { CardSkeleton, HeaderSkeleton } from "@/components/page-skeleton";

export default function Loading() {
  return (
    <>
      <HeaderSkeleton actions crumbs />
      <CardSkeleton className="h-48" />
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,3fr)]">
        <CardSkeleton className="h-72" />
        <CardSkeleton className="h-96" />
      </div>
    </>
  );
}
