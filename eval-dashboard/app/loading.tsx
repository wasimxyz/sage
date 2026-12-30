import { CardSkeleton, HeaderSkeleton } from "@/components/page-skeleton";

export default function Loading() {
  return (
    <>
      <HeaderSkeleton />
      <CardSkeleton className="h-64" />
      <CardSkeleton className="h-96" />
    </>
  );
}
