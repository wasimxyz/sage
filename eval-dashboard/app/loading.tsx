import { CardSkeleton, HeaderSkeleton } from "@/components/page-skeleton";

export default function Loading() {
  return (
    <>
      <HeaderSkeleton />
      <CardSkeleton className="h-40" />
      <CardSkeleton className="h-72" />
      <CardSkeleton className="h-56" />
    </>
  );
}
