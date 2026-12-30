import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { saveComparePair, saveFixedPairs } from "@/app/training/actions";
import type { CompareTraining } from "@/components/compare-pair-controls";
import { CompareView } from "@/components/compare-view";
import { loadSweep, loadSweepList } from "@/lib/load-reports";
import { sweepTitle } from "@/lib/page-titles.ts";
import {
  type CompareQuery,
  parseCompareQuery,
  sweepChoices,
} from "@/lib/reports/compare.ts";
import {
  decodeParam,
  sweepIdName,
  sweepLabels,
} from "@/lib/reports/sweep-view.ts";
import { savedComparePairs } from "@/lib/reports/training.ts";
import { readMarks } from "@/lib/reports/training-store.ts";
import { canMark, trainingFolder } from "@/lib/training-data.ts";

/** What saves a compare pair, once both setups are picked. Nothing when marking cannot save. */
async function trainingFor(
  sweepId: string,
  query: CompareQuery
): Promise<CompareTraining | undefined> {
  if (!canMark() || query.a === undefined || query.b === undefined) {
    return;
  }
  const where = {
    a: query.a,
    b: query.b,
    bsweep: query.bsweep,
    sweepId,
  };
  const marks = await readMarks(trainingFolder().dir).catch(() => []);
  return {
    saved: savedComparePairs(
      marks,
      { setupId: query.a, sweepId },
      { setupId: query.b, sweepId: query.bsweep ?? sweepId }
    ),
    saveFixed: saveFixedPairs.bind(null, where),
    savePair: saveComparePair.bind(null, where),
  };
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  return { title: `Compare · ${await sweepTitle(decodeParam(id))}` };
}

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ id }, search] = await Promise.all([params, searchParams]);
  const sweepId = decodeParam(id);
  const query = parseCompareQuery(search);
  const [sweep, list] = await Promise.all([
    loadSweep(sweepId),
    loadSweepList(),
  ]);
  if (sweep === null) {
    notFound();
  }
  // B comes from A's sweep unless the address names another one.
  const bSweep =
    query.bsweep === undefined || query.bsweep === sweepId
      ? sweep
      : await loadSweep(query.bsweep);
  return (
    <CompareView
      bSweep={bSweep}
      query={query}
      sweep={sweep}
      sweepLabel={sweepLabels(list).get(sweepId) ?? sweepIdName(sweepId)}
      sweeps={sweepChoices(list)}
      training={await trainingFor(sweepId, query)}
    />
  );
}
