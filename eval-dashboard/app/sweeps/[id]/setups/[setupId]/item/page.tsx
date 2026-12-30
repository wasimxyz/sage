import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { clearReaderMark, saveReaderMark } from "@/app/training/actions";
import { ItemReader } from "@/components/item-reader";
import { PageHeader } from "@/components/page-header";
import type {
  TrainingControls,
  TrainingMark,
} from "@/components/reader-training";
import { ReportProblem } from "@/components/report-problem";
import {
  loadDetails,
  loadSetupReport,
  loadSweepList,
} from "@/lib/load-reports";
import { sweepTitle } from "@/lib/page-titles.ts";
import { itemKey, itemName } from "@/lib/reports/item-view.ts";
import { readerNav, repliesOf, replyLabel } from "@/lib/reports/reader-view.ts";
import type { ReportItem } from "@/lib/reports/sweep-types.ts";
import {
  decodeParam,
  setupCrumb,
  sweepHref,
  sweepIdName,
  sweepLabels,
} from "@/lib/reports/sweep-view.ts";
import {
  marksOfItem,
  type TrainingMark as SavedMark,
} from "@/lib/reports/training.ts";
import { readMarks } from "@/lib/reports/training-store.ts";
import { canMark, trainingFolder } from "@/lib/training-data.ts";

interface Params {
  id: string;
  setupId: string;
}

interface Search {
  id?: string | string[];
  repeat?: string | string[];
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** What the panel shows for a saved mark. A pair with no rewritten reply was made in compare. */
function panelMark(mark: SavedMark | undefined): TrainingMark | undefined {
  if (mark === undefined) {
    return;
  }
  return {
    better: mark.better,
    fromCompare: mark.type === "pair" && mark.better === undefined,
    type: mark.type,
  };
}

/** The "Use for fine-tuning" panel's replies and the actions that save them. Nothing when marking cannot save. */
async function trainingFor(
  item: ReportItem,
  setup: { setupId: string; sweepId: string }
): Promise<TrainingControls | undefined> {
  if (!canMark()) {
    return;
  }
  const where = { ...setup, itemId: item.itemId, repeat: item.repeat };
  const saved = marksOfItem(
    await readMarks(trainingFolder().dir).catch(() => []),
    where
  );
  return {
    clear: clearReaderMark.bind(null, where),
    replies: repliesOf(item).map((reply, _, all) => ({
      label: replyLabel(reply, all.length),
      mark: panelMark(saved.get(reply.turn.position)),
      turn: reply.turn.position,
    })),
    save: saveReaderMark.bind(null, where),
  };
}

/** The repeat is 1 when the address leaves it out or gives nonsense. */
function repeatOf(value: string | undefined): number {
  const repeat = Number.parseInt(value ?? "1", 10);
  return Number.isInteger(repeat) && repeat >= 1 ? repeat : 1;
}

export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Promise<Params>;
  searchParams: Promise<Search>;
}): Promise<Metadata> {
  const [{ id }, search] = await Promise.all([params, searchParams]);
  const itemId = first(search.id);
  const name = itemId === undefined ? "Item" : itemName(itemId);
  return { title: `${name} · ${await sweepTitle(decodeParam(id))}` };
}

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<Params>;
  searchParams: Promise<Search>;
}) {
  const [{ id, setupId }, search] = await Promise.all([params, searchParams]);
  const itemId = first(search.id);
  const sweepId = decodeParam(id);
  const [data, list] = await Promise.all([
    loadSetupReport(sweepId, decodeParam(setupId)),
    loadSweepList(),
  ]);
  if (data === null || itemId === undefined) {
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
  const key = itemKey({ itemId, repeat: repeatOf(first(search.repeat)) });
  const item = report.items.find((candidate) => itemKey(candidate) === key);
  if (item === undefined) {
    notFound();
  }
  const summary = list.find((sweep) => sweep.id === sweepId)?.outcome;
  // Each person has their own details file. Older runs have none.
  const details = await loadDetails(data.sweepId, data.setupId, item.person);
  return (
    <ItemReader
      crumb={setupCrumb(
        report.setup,
        summary?.kind === "ok" ? summary.value : undefined
      )}
      details={details}
      item={item}
      nav={readerNav(report, item)}
      report={report}
      sweepLabel={sweepLabel}
      training={
        await trainingFor(item, {
          setupId: data.setupId,
          sweepId: data.sweepId,
        })
      }
    />
  );
}
