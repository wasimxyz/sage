import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { SweepReport } from "@/components/sweep-report";
import { loadSweep, loadSweepList } from "@/lib/load-reports";
import { sweepTitle } from "@/lib/page-titles.ts";
import {
  decodeParam,
  parseEffectMetric,
  parseRankingSort,
  sweepDestination,
  sweepIdName,
  sweepLabels,
} from "@/lib/reports/sweep-view.ts";

interface Search {
  dir?: string | string[];
  metric?: string | string[];
  sort?: string | string[];
  view?: string | string[];
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  return { title: await sweepTitle(decodeParam(id)) };
}

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Search>;
}) {
  const [{ id }, search] = await Promise.all([params, searchParams]);
  const sweep = await loadSweep(decodeParam(id));
  if (sweep === null) {
    notFound();
  }
  // A sweep of one or two setups has nothing to rank, so it opens the page that fits.
  if (sweep.summary.kind === "ok") {
    const destination = sweepDestination(
      sweep.summary.value,
      sweep.reports,
      first(search.view)
    );
    if (destination.kind === "redirect") {
      redirect(destination.href);
    }
  }
  const labels = sweepLabels(await loadSweepList());
  return (
    <SweepReport
      metric={parseEffectMetric(first(search.metric))}
      sort={parseRankingSort(first(search.sort), first(search.dir))}
      sweep={sweep}
      sweepLabel={labels.get(sweep.id) ?? sweepIdName(sweep.id)}
    />
  );
}
