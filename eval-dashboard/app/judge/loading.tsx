import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <>
      <div className="flex flex-col gap-2.5">
        <Skeleton className="h-9 w-48" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </div>
      <div className="flex flex-wrap gap-5">
        <Skeleton className="h-52 flex-[1_1_340px] rounded-xl" />
        <Skeleton className="h-52 flex-[2_1_560px] rounded-xl" />
      </div>
      <div className="flex flex-wrap gap-5">
        <Skeleton className="h-56 flex-[1_1_460px] rounded-xl" />
        <Skeleton className="h-56 flex-[1_1_460px] rounded-xl" />
      </div>
      <Skeleton className="h-28 rounded-xl" />
    </>
  );
}
