import { CardSkeleton, HeaderSkeleton } from "@/components/page-skeleton";
import { PanelRow } from "@/components/panel";

export default function Loading() {
  return (
    <>
      <HeaderSkeleton actions />
      <CardSkeleton className="h-28" />
      <PanelRow>
        <CardSkeleton className="h-72" />
        <CardSkeleton className="h-72" />
      </PanelRow>
      <CardSkeleton className="h-72" />
    </>
  );
}
