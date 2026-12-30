import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { SetupProblem, SetupReportView } from "@/components/setup-report";
import { loadSetupReport, loadSweep, loadSweepList } from "@/lib/load-reports";
import { setupTitle } from "@/lib/page-titles.ts";
import { viewOf } from "@/lib/reports/setup-view.ts";
import {
  decodeParam,
  sweepIdName,
  sweepLabels,
} from "@/lib/reports/sweep-view.ts";

interface Params {
  id: string;
  setupId: string;
}

interface Search {
  check?: string | string[];
  kind?: string | string[];
  person?: string | string[];
  tab?: string | string[];
}

function first(value: string | string[] | undefined): string | undefined {
  const text = Array.isArray(value) ? value[0] : value;
  return text === undefined || text.length === 0 ? undefined : text;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<Params>;
}): Promise<Metadata> {
  const { id, setupId } = await params;
  return { title: await setupTitle(decodeParam(id), decodeParam(setupId)) };
}

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<Params>;
  searchParams: Promise<Search>;
}) {
  const [{ id, setupId }, search] = await Promise.all([params, searchParams]);
  const sweepId = decodeParam(id);
  const [data, sweep, list] = await Promise.all([
    loadSetupReport(sweepId, decodeParam(setupId)),
    loadSweep(sweepId),
    loadSweepList(),
  ]);
  if (data === null) {
    notFound();
  }
  const sweepLabel = sweepLabels(list).get(sweepId) ?? sweepIdName(sweepId);
  if (data.outcome.kind !== "ok") {
    return (
      <SetupProblem
        kind={data.outcome.kind}
        message={data.outcome.message}
        setupId={data.setupId}
        sweepId={data.sweepId}
        sweepLabel={sweepLabel}
      />
    );
  }
  return (
    <SetupReportView
      report={data.outcome.value}
      sweep={sweep}
      sweepLabel={sweepLabel}
      view={{
        check: first(search.check),
        kind: first(search.kind),
        person: first(search.person),
        tab: viewOf(first(search.tab), first(search.check)),
      }}
    />
  );
}
