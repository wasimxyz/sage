import { CardSkeleton, HeaderSkeleton } from "@/components/page-skeleton";
import { PanelRow } from "@/components/panel";

export default function Loading() {
  return (
    <>
      <HeaderSkeleton crumbs />
      <PanelRow>
        <CardSkeleton className="h-16" />
        <CardSkeleton className="h-16" />
      </PanelRow>
      <CardSkeleton className="h-32" />
      <CardSkeleton className="h-28" />
      <PanelRow>
        <CardSkeleton className="h-72" />
        <CardSkeleton className="h-72" />
      </PanelRow>
      <CardSkeleton className="h-64" />
    </>
  );
}
