import { CardSkeleton, HeaderSkeleton } from "@/components/page-skeleton";
import { PanelRow } from "@/components/panel";

export default function Loading() {
  return (
    <>
      <HeaderSkeleton actions crumbs />
      <PanelRow>
        <CardSkeleton className="h-80" />
        <CardSkeleton className="h-80" />
      </PanelRow>
      <CardSkeleton className="h-64" />
      <CardSkeleton className="h-96" />
    </>
  );
}
