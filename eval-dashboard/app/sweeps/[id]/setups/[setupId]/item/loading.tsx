import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-2">
          <Skeleton className="h-4 w-64" />
          <Skeleton className="h-8 w-72" />
          <Skeleton className="h-6 w-96 max-w-full" />
        </div>
        <Skeleton className="h-10 w-72 max-w-full" />
      </div>
      <div className="flex flex-wrap items-start gap-5">
        <div className="flex min-w-0 flex-[2_1_520px] flex-col gap-4">
          <Skeleton className="h-96 rounded-[14px]" />
          <Skeleton className="h-32 rounded-[14px]" />
        </div>
        <Skeleton className="h-96 min-w-0 flex-[1_1_340px] rounded-[14px]" />
      </div>
    </>
  );
}
