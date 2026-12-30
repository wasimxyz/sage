import { CardSkeleton, HeaderSkeleton } from "@/components/page-skeleton";

export default function Loading() {
  return (
    <>
      <HeaderSkeleton crumbs />
      <CardSkeleton className="h-4" />
      <div className="grid items-start gap-6 md:grid-cols-[240px_minmax(0,1fr)]">
        <CardSkeleton className="h-96" />
        <CardSkeleton className="h-96" />
      </div>
    </>
  );
}
