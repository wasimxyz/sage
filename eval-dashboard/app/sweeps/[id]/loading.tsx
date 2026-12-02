import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-2.5">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-9 w-64" />
          <Skeleton className="h-4 w-80 max-w-full" />
        </div>
        <Skeleton className="h-10 w-48" />
      </div>
      <div className="flex flex-wrap gap-5">
        <Skeleton className="h-[340px] flex-[1_1_340px] rounded-xl" />
        <Skeleton className="h-[340px] flex-[2_1_560px] rounded-xl" />
      </div>
      <div className="flex flex-wrap gap-5">
        <Skeleton className="h-64 flex-[3_1_560px] rounded-xl" />
        <Skeleton className="h-64 flex-[2_1_340px] rounded-xl" />
      </div>
      <Skeleton className="h-96 rounded-xl" />
    </>
  );
}
