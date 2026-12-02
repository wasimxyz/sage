import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-2.5">
          <Skeleton className="h-4 w-44" />
          <Skeleton className="h-9 w-56" />
          <Skeleton className="h-6 w-72 max-w-full" />
        </div>
        <Skeleton className="h-10 w-64" />
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(240px,1fr))] gap-3">
        <Skeleton className="h-24 rounded-xl" />
        <Skeleton className="h-24 rounded-xl" />
        <Skeleton className="h-24 rounded-xl" />
        <Skeleton className="h-24 rounded-xl" />
      </div>
      <div className="flex flex-wrap gap-5">
        <Skeleton className="h-96 flex-[3_1_560px] rounded-xl" />
        <Skeleton className="h-96 flex-[2_1_340px] rounded-xl" />
      </div>
      <Skeleton className="h-64 rounded-xl" />
    </>
  );
}
