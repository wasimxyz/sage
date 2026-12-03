import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <>
      <div className="flex flex-col gap-2">
        <Skeleton className="h-4 w-48" />
        <Skeleton className="h-8 w-40" />
      </div>
      <div className="flex flex-wrap gap-3">
        <Skeleton className="h-14 min-w-0 flex-[1_1_420px] rounded-xl" />
        <Skeleton className="h-14 min-w-0 flex-[1_1_420px] rounded-xl" />
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-3">
        {["counted", "rubric", "hard", "first", "swap"].map((key) => (
          <Skeleton className="h-24 rounded-xl" key={key} />
        ))}
      </div>
      <Skeleton className="h-28 rounded-[14px]" />
      <div className="flex flex-wrap gap-5">
        <Skeleton className="h-72 min-w-0 flex-[3_1_560px] rounded-[14px]" />
        <Skeleton className="h-72 min-w-0 flex-[2_1_340px] rounded-[14px]" />
      </div>
      <Skeleton className="h-64 rounded-[14px]" />
    </>
  );
}
