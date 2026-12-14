import { CircleAlertIcon } from "lucide-react";
import { SeriesDot } from "@/components/chip";
import {
  CompareSelectedButton,
  CompareSelectionProvider,
} from "@/components/compare-selection";
import { TickIcon } from "@/components/hard-check-icons";
import { HardCheckSummary } from "@/components/hard-check-summary";
import { HeatMapPanel } from "@/components/heat-map";
import { InfoTip } from "@/components/info-tip";
import { MetaItem, PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { QualitySpeedChart } from "@/components/quality-speed-chart";
import { RankingPanel } from "@/components/ranking-table";
import { ReportProblem } from "@/components/report-problem";
import { SettingEffectsPanel } from "@/components/setting-effects";
import { BestSetupPanel } from "@/components/sweep-best-setup";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { checkLabel } from "@/lib/reports/check-info.ts";
import {
  formatDate,
  formatDay,
  formatDayTime,
  formatHours,
  formatUsd,
} from "@/lib/reports/format.ts";
import type {
  JudgeCheckMiss,
  SweepData,
  SweepSummary,
} from "@/lib/reports/sweep-types.ts";
import {
  cloudModelsCostTip,
  costNoun,
  costTip,
  type EffectMetric,
  hardCheckPassCounts,
  heatMap,
  type RankingSort,
  rankingRows,
  scatterChart,
  settingEffects,
  setupName,
  sweepIdName,
  sweepName,
} from "@/lib/reports/sweep-view.ts";

const homeCrumb = { href: "/", label: "Sweeps" };

export function SweepReport({
  metric,
  sort,
  sweep,
}: {
  metric: EffectMetric;
  sort: RankingSort;
  sweep: SweepData;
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
    />
  );
}

function titleOf(summary: SweepSummary, sweep: SweepData): string {
  const name = sweepName(summary);
  return sweep.date === undefined
    ? `${name} sweep`
    : `${name} sweep, ${formatDay(sweep.date)}`;
}

/** The sentence under the title's "?": the file, when it started, what it ran, and the id. */
function aboutText(summary: SweepSummary, sweep: SweepData): string {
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
  parts.push(`Id: ${sweep.id}.`);
  return parts.join(" ");
}

function SweepBody({
  metric,
  sort,
  summary,
  sweep,
}: {
  metric: EffectMetric;
  sort: RankingSort;
  summary: SweepSummary;
  sweep: SweepData;
}) {
  const rows = rankingRows(summary, sweep.reports);
  const [first, second] = rows;
  const comparable = rows.filter((row) => row.state === "ok");
  const scatter = scatterChart(summary, sweep.reports);
  const effects = settingEffects(summary, sweep.reports, metric);
  const names = new Map(
    rows.map((row) => [
      row.entry.setupId,
      row.setup === undefined ? row.label : setupName(row.setup, summary.axes),
    ])
  );
  const heat = heatMap(summary, sweep.reports, 12);
  heat.rows = heat.rows.map((row) => ({
    ...row,
    label: names.get(row.setupId) ?? row.label,
  }));
  const labels = new Map(
    rows.map((row) => [
      row.entry.setupId,
      `#${row.rank} ${names.get(row.entry.setupId) ?? row.label}`,
    ])
  );
  const { actual, estimate } = summary;
  const runHours = actual.hours ?? estimate.hours;
  const costValue = actual.costUsd ?? estimate.costUsd;
  return (
    <CompareSelectionProvider
      initial={comparable.slice(0, 2).map((row) => row.entry.setupId)}
      order={rows.map((row) => row.entry.setupId)}
      sweepId={sweep.id}
    >
      <PageHeader
        actions={<CompareSelectedButton />}
        crumbs={[homeCrumb, { label: sweepName(summary) }]}
        meta={
          <>
            <MetaItem label={rows.length === 1 ? "setup" : "setups"}>
              {rows.length}
            </MetaItem>
            <MetaItem
              label={actual.hours === null ? "estimated run time" : "run time"}
              tip={{
                content:
                  actual.hours === null
                    ? `The sweep did not record how long it took. The runner estimated ${formatHours(estimate.hours)} before it started.`
                    : `The sweep took ${formatHours(actual.hours)}. The runner estimated ${formatHours(estimate.hours)} before it started.`,
                label: "About run time",
              }}
            >
              {formatHours(runHours)}
            </MetaItem>
            <MetaItem
              label={
                actual.costUsd === null
                  ? `estimated ${costNoun(summary.cloud)}`
                  : costNoun(summary.cloud)
              }
              tip={{
                content: [
                  costTip(summary.cloud),
                  cloudModelsCostTip(summary.cloudModelUsd),
                  `The runner estimated ${formatUsd(estimate.costUsd)} before it started.`,
                ]
                  .filter((part) => part.length > 0)
                  .join(" "),
                label: "About cost",
              }}
            >
              {formatUsd(costValue)}
            </MetaItem>
            <JudgeCheckStatus passed={summary.judgeCheckPassed} />
          </>
        }
        tip={{ content: aboutText(summary, sweep), label: "About this sweep" }}
        title={titleOf(summary, sweep)}
      />

      <JudgeCheckMisses
        misses={summary.judgeCheckMisses}
        passed={summary.judgeCheckPassed}
      />

      {first === undefined ? (
        <Panel title="Ranking">
          <p className="text-muted-foreground text-[13px]">
            The summary for this sweep has an empty ranking.
          </p>
        </Panel>
      ) : (
        <>
          <section className="flex flex-wrap gap-5">
            <BestSetupPanel
              first={first}
              second={second}
              summary={summary}
              sweepId={sweep.id}
            />
            <Panel
              className="flex-[2_1_560px]"
              right={
                <div className="text-subtle-foreground flex flex-wrap gap-3.5 text-xs">
                  {scatter.legend.map((entry) => (
                    <span
                      className="inline-flex items-center gap-1.5"
                      key={entry.value}
                    >
                      <SeriesDot
                        className="size-2.5"
                        colorIndex={entry.colorIndex}
                      />
                      {entry.label}
                    </span>
                  ))}
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="border-muted-foreground size-2.5 rounded-full border-2"
                    />
                    fails a hard check
                  </span>
                </div>
              }
              tip={{
                content:
                  "Each dot is one setup. Higher means the judge liked the replies more. Further left means Sage starts replying sooner. Dots right of the line fail Fast enough. A filled dot passes every hard check, and a ring fails at least one.",
                label: "How to read this chart",
              }}
              title="Quality and speed"
            >
              {scatter.points.length === 0 ? (
                <p className="text-muted-foreground text-[13px]">
                  No setup has both a first-word time and a rubric mean yet.
                </p>
              ) : (
                <QualitySpeedChart
                  label="Scatter plot of rubric mean against median wait for the first word, one dot per setup"
                  points={scatter.points}
                  speedLimitSeconds={scatter.speedLimitSeconds}
                  x={scatter.x}
                  y={scatter.y}
                />
              )}
              {scatter.omitted > 0 ? (
                <p className="text-faint mt-2 text-xs">
                  {scatter.omitted}{" "}
                  {scatter.omitted === 1 ? "setup is" : "setups are"} not on the
                  chart. {scatter.omitted === 1 ? "It has" : "They have"} no
                  first-word time or no rubric mean.
                </p>
              ) : null}
            </Panel>
          </section>

          <section className="flex flex-wrap gap-5">
            <SettingEffectsPanel
              effects={effects}
              labels={labels}
              sort={sort}
              sweepId={sweep.id}
            />
            <HardCheckSummary counts={hardCheckPassCounts(summary)} />
          </section>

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

function JudgeCheckStatus({ passed }: { passed: boolean }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 ${passed ? "text-pass" : "text-fail"}`}
    >
      {passed ? (
        <TickIcon size={14} strokeWidth={2.4} />
      ) : (
        <CircleAlertIcon aria-hidden="true" className="size-3.5" />
      )}
      {passed ? "Judge check passed" : "Judge check failed"}
      <InfoTip label="About the judge check">
        {passed
          ? "Before the sweep, the judge graded replies with known problems. It caught every planted problem and flagged no clean reply."
          : "Before the sweep, the judge graded replies with known problems. It missed a planted problem or flagged a clean reply. The misses are listed below."}
      </InfoTip>
    </span>
  );
}

function JudgeCheckMisses({
  misses,
  passed,
}: {
  misses: JudgeCheckMiss[];
  passed: boolean;
}) {
  if (passed) {
    return null;
  }
  return (
    <Alert
      className="border-fail-line bg-fail-panel text-fail-strong"
      variant="destructive"
    >
      <CircleAlertIcon aria-hidden="true" />
      <AlertTitle>The judge check did not pass</AlertTitle>
      <AlertDescription className="text-fail-strong">
        {misses.length === 0 ? (
          "The summary lists no misses."
        ) : (
          <ul className="flex flex-col gap-1">
            {misses.map((miss) => (
              <li key={`${miss.itemId}-${miss.check}`}>
                <span className="font-mono">{miss.itemId}</span> ·{" "}
                {miss.kind === "false-alarm" ? "false alarm" : "missed"} ·{" "}
                {checkLabel(miss.check)}
                {miss.detail.length > 0 ? `. ${miss.detail}` : ""}
              </li>
            ))}
          </ul>
        )}
      </AlertDescription>
    </Alert>
  );
}
