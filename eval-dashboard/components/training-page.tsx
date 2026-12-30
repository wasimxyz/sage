import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { PanelRow } from "@/components/panel";
import { ExportPanel } from "@/components/training-export";
import { MarksPanel } from "@/components/training-marks";
import { CoveragePanel, StatsPanel } from "@/components/training-stats";
import {
  SuggestedView,
  type SuggestionRow,
} from "@/components/training-suggested";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { loadSweep, loadSweepList } from "@/lib/load-reports";
import type {
  SetupReport,
  SweepData,
  SweepListItem,
} from "@/lib/reports/sweep-types.ts";
import {
  setupLabel,
  sweepLabels,
  varyingDimensions,
} from "@/lib/reports/sweep-view.ts";
import {
  coverageByExpect,
  type ExportMarkSummary,
  filterMarks,
  knownKinds,
  markCounts,
  markPeople,
  markResolves,
  newestFirst,
  parseMarkTab,
  suggestedReplies,
  type TrainingMark,
} from "@/lib/reports/training.ts";
import { readMarksFile } from "@/lib/reports/training-store.ts";
import { markRows } from "@/lib/reports/training-view.ts";
import {
  canMark,
  loadMarkReports,
  loadSystemPrompts,
  reportKey,
  trainingFolder,
} from "@/lib/training-data.ts";

export interface TrainingSearch {
  setup?: string;
  sweep?: string;
  type?: string;
  view?: string;
}

const tip =
  "Replies you marked in the reader or in compare. Export them to fine-tune a local model with LoRA, then run it as a new chat model in a sweep.";

/** The setup reports of a sweep that read, in the order the sweep holds them. */
function readableReports(sweep: SweepData | null): SetupReport[] {
  return sweep === null
    ? []
    : [...sweep.reports.values()].flatMap((outcome) =>
        outcome.kind === "ok" ? [outcome.value] : []
      );
}

/** The sweeps the suggested view can pick: those whose summary reads. */
function pickable(list: readonly SweepListItem[]): SweepListItem[] {
  return list.filter((item) => item.outcome.kind === "ok");
}

function suggestionsOf(
  sweep: SweepData | null,
  marks: readonly TrainingMark[],
  setupId?: string
): SuggestionRow[] {
  const marked = new Set(marks.map((mark) => mark.id));
  const axes = sweep?.summary.kind === "ok" ? sweep.summary.value.axes : {};
  return readableReports(sweep)
    .filter((report) => setupId === undefined || report.setupId === setupId)
    .flatMap((report) =>
      suggestedReplies(report, marked).map((reply) => ({
        ...reply,
        setup: setupLabel(report.setup, varyingDimensions(axes)),
      }))
    )
    .sort((x, y) => y.rubricMean - x.rubricMean);
}

/** The marks and their reports, the Export panel's summary, and the table. */
async function MarksView({
  marks,
  list,
  newest,
  suggestions,
  tab,
}: {
  list: readonly SweepListItem[];
  marks: readonly TrainingMark[];
  newest: SweepData | null;
  suggestions: number;
  tab: ReturnType<typeof parseMarkTab>;
}) {
  const reports = await loadMarkReports(marks);
  const systems = await loadSystemPrompts(reports);
  const counts = markCounts(marks);
  const lookup = (sweepId: string, setupId: string) =>
    reports.get(reportKey(sweepId, setupId));
  const summaries: ExportMarkSummary[] = marks.map((mark) => ({
    person: mark.person,
    promptOk: systems.get(reportKey(mark.sweepId, mark.setupId)) !== undefined,
    type: mark.type,
    usable: markResolves(mark, lookup),
  }));
  const axesBySweep = new Map(
    list.map((item) => [
      item.id,
      item.outcome.kind === "ok" ? item.outcome.value.axes : {},
    ])
  );
  const rows = markRows(newestFirst(filterMarks(marks, tab)), {
    axes: (sweepId) => axesBySweep.get(sweepId) ?? {},
    report: lookup,
  });
  const { sweeps } = counts;
  return (
    <>
      <PageHeader
        actions={
          list.length === 0 ? undefined : (
            <Button
              nativeButton={false}
              render={
                <Link
                  href={
                    newest === null
                      ? "/training?view=suggested"
                      : `/training?view=suggested&sweep=${encodeURIComponent(newest.id)}`
                  }
                />
              }
              size="lg"
              variant="outline"
            >
              {suggestions > 0
                ? `Review ${suggestions} suggested ${suggestions === 1 ? "reply" : "replies"}`
                : "Review suggested replies"}
            </Button>
          )
        }
        facts={
          counts.total === 0
            ? undefined
            : [
                `${counts.total} marked from ${sweeps} ${sweeps === 1 ? "sweep" : "sweeps"}`,
              ]
        }
        tip={{ content: tip, label: "About training data" }}
        title="Training data"
      />
      {counts.total === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>Nothing is marked yet</EmptyTitle>
            <EmptyDescription>
              Mark replies in the item reader or on the compare page. They show
              here with the export.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <StatsPanel counts={counts} />
          <PanelRow>
            <CoveragePanel
              rows={coverageByExpect(
                marks,
                knownKinds(readableReports(newest))
              )}
            />
            <ExportPanel
              day={new Date().toISOString().slice(0, 10)}
              marks={summaries}
              people={markPeople(marks)}
            />
          </PanelRow>
          <MarksPanel
            canMark={canMark()}
            counts={counts}
            rows={rows}
            tab={tab}
          />
        </>
      )}
    </>
  );
}

/**
 * The replies you marked for fine-tuning, how well they cover each kind of
 * message, and the export. `view=suggested` shows the replies of one sweep to
 * accept instead.
 */
export async function TrainingPage({ search }: { search: TrainingSearch }) {
  const [loaded, list] = await Promise.all([
    readMarksFile(trainingFolder().dir),
    loadSweepList(),
  ]);
  const marks = loaded ?? [];
  const sweeps = pickable(list);
  const named =
    search.sweep === undefined
      ? undefined
      : sweeps.find((item) => item.id === search.sweep);
  const chosen = named ?? sweeps[0];
  const sweep = chosen === undefined ? null : await loadSweep(chosen.id);
  if (search.view === "suggested") {
    const labels = sweepLabels(list);
    const setupId = readableReports(sweep).some(
      (report) => report.setupId === search.setup
    )
      ? (search.setup ?? "")
      : "";
    const axes = sweep?.summary.kind === "ok" ? sweep.summary.value.axes : {};
    return (
      <SuggestedView
        canMark={canMark()}
        rows={suggestionsOf(sweep, marks, setupId === "" ? undefined : setupId)}
        setupId={setupId}
        setupOptions={[
          { label: "Every setup", value: "" },
          ...readableReports(sweep).map((report) => ({
            label: setupLabel(report.setup, varyingDimensions(axes)),
            value: report.setupId,
          })),
        ]}
        sweepId={chosen?.id ?? ""}
        sweepOptions={sweeps.map((item) => ({
          label: labels.get(item.id) ?? item.id,
          value: item.id,
        }))}
      />
    );
  }
  return (
    <MarksView
      list={list}
      marks={marks}
      newest={sweep}
      suggestions={suggestionsOf(sweep, marks).length}
      tab={parseMarkTab(search.type)}
    />
  );
}
