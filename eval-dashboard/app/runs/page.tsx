import type { Metadata } from "next";

import { OlderRuns } from "@/components/older-runs";
import { loadRunSummaries } from "@/lib/load-reports";

export const metadata: Metadata = { title: "Older runs" };

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ embed?: string | string[] }>;
}) {
  const { embed } = await searchParams;
  return (
    <OlderRuns
      embed={Array.isArray(embed) ? embed[0] : embed}
      runs={await loadRunSummaries()}
    />
  );
}
