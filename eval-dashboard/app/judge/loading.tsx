import { CardSkeleton, HeaderSkeleton } from "@/components/page-skeleton";
import { PanelRow } from "@/components/panel";

export default function Loading() {
  return (
    <>
      <HeaderSkeleton />
      <PanelRow>
        <CardSkeleton className="h-56" />
        <CardSkeleton className="h-56" />
      </PanelRow>
      <PanelRow>
        <CardSkeleton className="h-56" />
        <CardSkeleton className="h-56" />
      </PanelRow>
    </>
  );
}
