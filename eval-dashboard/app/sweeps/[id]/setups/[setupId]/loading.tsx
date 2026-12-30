import { CardSkeleton, HeaderSkeleton } from "@/components/page-skeleton";
import { PanelRow } from "@/components/panel";

export default function Loading() {
  return (
    <>
      <HeaderSkeleton actions crumbs />
      <CardSkeleton className="h-56" />
      <CardSkeleton className="h-96" />
      <PanelRow>
        <CardSkeleton className="h-72" />
        <CardSkeleton className="h-72" />
      </PanelRow>
    </>
  );
}
