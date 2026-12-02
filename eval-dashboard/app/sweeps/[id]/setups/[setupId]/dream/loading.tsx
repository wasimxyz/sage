import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-2">
          <Skeleton className="h-4 w-64" />
          <Skeleton className="h-8 w-56" />
          <Skeleton className="h-4 w-96 max-w-full" />
        </div>
        <Skeleton className="h-9 w-72 max-w-full" />
      </div>
      <div className="flex flex-wrap gap-3">
        {["severe", "other", "checked"].map((key) => (
          <Skeleton
            className="h-24 min-w-0 flex-[1_1_200px] rounded-xl"
            key={key}
          />
        ))}
        <Skeleton className="h-24 min-w-0 flex-[2_1_340px] rounded-xl" />
      </div>
      <div className="flex flex-wrap items-start gap-5">
        <Skeleton className="h-72 min-w-0 flex-[1_1_280px] rounded-[14px]" />
        <Skeleton className="h-96 min-w-0 flex-[3_1_620px] rounded-[14px]" />
      </div>
    </>
  );
}
