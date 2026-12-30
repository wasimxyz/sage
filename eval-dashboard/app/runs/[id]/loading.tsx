import { CardSkeleton, HeaderSkeleton } from "@/components/page-skeleton";

export default function Loading() {
  return (
    <>
      <HeaderSkeleton crumbs />
      <CardSkeleton className="h-64" />
      <CardSkeleton className="h-56" />
      <CardSkeleton className="h-72" />
    </>
  );
}
