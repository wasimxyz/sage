import type { Metadata } from "next";

import { HomeDashboard } from "@/components/home-dashboard";
import { loadRunSummaries, loadSweepList } from "@/lib/load-reports";

// The layout's template skips the page in its own folder, so this one is written out.
export const metadata: Metadata = {
  title: { absolute: "Sweeps · Sage Eval Dashboard" },
};

type Search = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | undefined {
  const text = Array.isArray(value) ? value[0] : value;
  return text === undefined || text.length === 0 ? undefined : text;
}

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Search>;
}) {
  const search = await searchParams;
  const [runs, sweeps] = await Promise.all([
    loadRunSummaries(),
    loadSweepList(),
  ]);
  return (
    <HomeDashboard
      now={new Date()}
      runs={runs}
      search={{
        dates: first(search.dates),
        embed: first(search.embed),
        file: first(search.file),
        page: first(search.page),
        setup: first(search.setup),
        setupfile: first(search.setupfile),
      }}
      sweeps={sweeps}
    />
  );
}
