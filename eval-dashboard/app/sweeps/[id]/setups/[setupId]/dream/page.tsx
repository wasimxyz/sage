import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { DreamReport } from "@/components/dream-report";
import { PageHeader } from "@/components/page-header";
import { ReportProblem } from "@/components/report-problem";
import {
  loadDetails,
  loadSetupReport,
  loadSweepList,
} from "@/lib/load-reports";
import { sweepTitle } from "@/lib/page-titles.ts";
import { dreamView, parseDreamQuery } from "@/lib/reports/dream-view.ts";
import {
  decodeParam,
  setupCrumb,
  sweepHref,
  sweepIdName,
  sweepLabels,
} from "@/lib/reports/sweep-view.ts";

interface Params {
  id: string;
  setupId: string;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<Params>;
}): Promise<Metadata> {
  const { id } = await params;
  return { title: `What Dream wrote · ${await sweepTitle(decodeParam(id))}` };
}

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<Params>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ id, setupId }, search] = await Promise.all([params, searchParams]);
  const sweepId = decodeParam(id);
  const [data, list] = await Promise.all([
    loadSetupReport(sweepId, decodeParam(setupId)),
    loadSweepList(),
  ]);
  if (data === null) {
    notFound();
  }
  const sweepLabel = sweepLabels(list).get(sweepId) ?? sweepIdName(sweepId);
  if (data.outcome.kind !== "ok") {
    return (
      <>
        <PageHeader
          crumbs={[
            { href: "/", label: "Sweeps" },
            { href: sweepHref(data.sweepId), label: sweepLabel },
          ]}
          title={data.setupId}
        />
        <ReportProblem
          kind={data.outcome.kind}
          message={data.outcome.message}
          what="setup report"
        />
      </>
    );
  }
  const report = data.outcome.value;
  const query = parseDreamQuery(search);
  // Each person's sources are graded in that person's details file, so only the open source's is read.
  const { selected } = dreamView(report, query);
  const details =
    selected === undefined
      ? null
      : await loadDetails(data.sweepId, data.setupId, selected.item.person);
  const summary = list.find((sweep) => sweep.id === sweepId)?.outcome;
  return (
    <DreamReport
      crumb={setupCrumb(
        report.setup,
        summary?.kind === "ok" ? summary.value : undefined
      )}
      details={details}
      query={query}
      report={report}
      sweepLabel={sweepLabel}
    />
  );
}
