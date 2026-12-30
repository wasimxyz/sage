import type { Metadata } from "next";
import { Suspense } from "react";

import { HomeDashboard } from "@/components/home-dashboard";
import { ModelFailuresPanel } from "@/components/model-failures";
import { CardSkeleton } from "@/components/page-skeleton";
import { loadSweepList } from "@/lib/load-reports";

// The layout's template skips the page in its own folder, so this one is written out.
export const metadata: Metadata = {
  title: { absolute: "Sweeps · Sage Eval Dashboard" },
};

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ page?: string | string[] }>;
}) {
  const { page } = await searchParams;
  const sweeps = await loadSweepList();
  return (
    <HomeDashboard
      models={
        // It reads whole setup reports, so the table doesn't wait for it.
        <Suspense fallback={<CardSkeleton className="h-64" />}>
          <ModelFailuresPanel sweeps={sweeps} />
        </Suspense>
      }
      page={Array.isArray(page) ? page[0] : page}
      sweeps={sweeps}
    />
  );
}
