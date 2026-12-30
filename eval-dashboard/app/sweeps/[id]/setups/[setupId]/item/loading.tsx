import { CardSkeleton, HeaderSkeleton } from "@/components/page-skeleton";

export default function Loading() {
  return (
    <>
      <HeaderSkeleton actions crumbs />
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <CardSkeleton className="h-96" />
        <CardSkeleton className="h-96" />
      </div>
    </>
  );
}
