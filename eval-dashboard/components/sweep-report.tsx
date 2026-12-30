import { CompareSelectionProvider } from "@/components/compare-selection";
import { HeatMapPanel } from "@/components/heat-map";
import { PageHeader } from "@/components/page-header";
import { PanelRow } from "@/components/panel";
import { QualitySpeedPanel } from "@/components/quality-speed-chart";
import { RankingPanel } from "@/components/ranking-table";
import { ReportProblem } from "@/components/report-problem";
import { SettingEffectsPanel } from "@/components/setting-effects";
import { BestSetupPanel } from "@/components/sweep-best-setup";
import { JudgeCheckMisses, sweepFacts } from "@/components/sweep-facts";
import {
  formatDate,
  formatDay,
  formatDayTime,
  formatHours,
  formatUsd,
} from "@/lib/reports/format.ts";
import type { SweepData, SweepSummary } from "@/lib/reports/sweep-types.ts";
import {
  cloudModelsCostTip,
  costTip,
  type EffectMetric,
  heatMap,
  type RankingSort,
  rankingRows,
  scatterChart,
  settingEffects,
  sharedSettings,
  sweepIdName,
  sweepName,
} from "@/lib/reports/sweep-view.ts";

const homeCrumb = { href: "/", label: "Sweeps" };

/** How many setups need both numbers before the quality and speed chart says anything. */
const chartFloor = 3;

export function SweepReport({
  metric,
  sort,
  sweep,
  sweepLabel,
}: {
  metric: EffectMetric;
  sort: RankingSort;
  sweep: SweepData;
  sweepLabel: string;
}) {
  const { summary } = sweep;
  if (summary.kind !== "ok") {
    return (
      <>
        <PageHeader
          crumbs={[homeCrumb, { label: sweepIdName(sweep.id) }]}
          title={sweep.id}
        />
        <ReportProblem
          kind={summary.kind}
          message={summary.message}
          what="sweep summary"
        />
      </>
    );
  }
  return (
    <SweepBody
      metric={metric}
      sort={sort}
      summary={summary.value}
      sweep={sweep}
      sweepLabel={sweepLabel}
    />
  );
}

function titleOf(summary: SweepSummary, sweep: SweepData): string {
  const name = sweepName(summary);
  return sweep.date === undefined
    ? `${name} sweep`
    : `${name} sweep, ${formatDay(sweep.date)}`;
}

/** The help text of the title: the file, when it started, what it ran, how long and how much, and what every setup shares. */
function aboutText(summary: SweepSummary, sweep: SweepData): string {
  const { actual, estimate } = summary;
  const parts: string[] = [];
  if (summary.sweepFile.length > 0) {
    let started = "";
    if (sweep.startedAt !== undefined) {
      started = `, started ${formatDayTime(sweep.startedAt)}`;
    } else if (sweep.date !== undefined) {
      started = `, ran on ${formatDate(sweep.date)}`;
    }
    parts.push(`Sweep file ${summary.sweepFile}${started}.`);
  }
  if (summary.tests.length > 0) {
    parts.push(`Tests: ${summary.tests.join(", ")}.`);
  }
  if (summary.tags.length > 0) {
    parts.push(`Tags: ${summary.tags.join(", ")}.`);
  }
  parts.push(
    `The runner estimated ${formatHours(estimate.hours)} and ${formatUsd(estimate.costUsd)} before it started.`
  );
  if (actual.hours === null) {
    parts.push("The sweep did not record how long it took.");
  }
  parts.push(`Cost: ${costTip(summary.cloud)}`);
  const cloudModels = cloudModelsCostTip(summary.cloudModelUsd);
  if (cloudModels.length > 0) {
    parts.push(cloudModels);
  }
  const shared = sharedSettings(summary);
  if (shared.length > 0) {
    parts.push(`Same for every setup: ${shared}`);
  }
  parts.push(`Id: ${sweep.id}.`);
  return parts.join(" ");
}

function SweepBody({
  metric,
  sort,
  summary,
  sweep,
  sweepLabel,
}: {
  metric: EffectMetric;
  sort: RankingSort;
  summary: SweepSummary;
  sweep: SweepData;
  sweepLabel: string;
}) {
  const rows = rankingRows(summary, sweep.reports);
  const comparable = rows.filter((row) => row.state === "ok");
  const scatter = scatterChart(summary, sweep.reports);
  const effects = settingEffects(summary, sweep.reports, metric);
  const heat = heatMap(summary, sweep.reports, 12);
  return (
    <CompareSelectionProvider
      initial={comparable.slice(0, 2).map((row) => row.entry.setupId)}
      order={rows.map((row) => row.entry.setupId)}
      sweepId={sweep.id}
    >
      <PageHeader
        crumbs={[homeCrumb, { label: sweepLabel }]}
        facts={[
          `${rows.length} ${rows.length === 1 ? "setup" : "setups"}`,
          ...sweepFacts(summary),
        ]}
        tip={{ content: aboutText(summary, sweep), label: "About this sweep" }}
        title={titleOf(summary, sweep)}
      />

      <JudgeCheckMisses
        misses={summary.judgeCheckMisses}
        passed={summary.judgeCheckPassed}
      />

      {rows.length === 0 ? null : (
        <>
          <PanelRow stretch>
            <BestSetupPanel rows={rows} summary={summary} sweepId={sweep.id} />
            {scatter.points.length < chartFloor ? null : (
              <QualitySpeedPanel chart={scatter} sweepId={sweep.id} />
            )}
          </PanelRow>

          <SettingEffectsPanel
            metric={metric}
            rows={effects}
            setups={rows.length}
            sort={sort}
            sweepId={sweep.id}
          />

          <RankingPanel
            metric={metric}
            rows={rows}
            sort={sort}
            summary={summary}
            sweepId={sweep.id}
          />

          <HeatMapPanel heat={heat} sweepId={sweep.id} />
        </>
      )}
    </CompareSelectionProvider>
  );
}
