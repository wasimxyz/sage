import { Suspense } from "react";

import { AutoSubmitForm } from "@/components/filter-form";
import { FilterSelect } from "@/components/filter-select";
import { SweepLineChart } from "@/components/history-chart";
import { InfoTip } from "@/components/info-tip";
import { Panel } from "@/components/panel";
import { Skeleton } from "@/components/ui/skeleton";
import { loadSetupReport, loadSweep } from "@/lib/load-reports";
import {
  alwaysFailedChecks,
  hardFailedWords,
  historyCharts,
  historySetups,
  historyStamp,
  type SweepFileOption,
  sweepFileKey,
} from "@/lib/reports/overview-view.ts";
import { setupHistoryPoints } from "@/lib/reports/setup-view.ts";
import type { SweepListItem } from "@/lib/reports/sweep-types.ts";
import { setupName } from "@/lib/reports/sweep-view.ts";

const panelTip =
  "A setup keeps the same id in every sweep, so you can follow it over time. Each point is one sweep with the same sweep file. Hover a point for its date and value.";

export interface HistoryChoice {
  /** The sweep file the lines are for. */
  file?: string;
  /** Where the form sends the page, with the other filters as hidden inputs. */
  hidden: Record<string, string>;
  setup?: string;
}

/**
 * A name for each setup of the newest sweep, from its reports, and for the
 * chosen setup from the newest sweep that ran it. Other setups keep their id.
 */
async function setupLabels(
  newestFirst: readonly SweepListItem[],
  chosen: string | undefined
): Promise<Map<string, string>> {
  const labels = new Map<string, string>();
  const [newest] = newestFirst;
  if (newest !== undefined && newest.outcome.kind === "ok") {
    const sweep = await loadSweep(newest.id);
    if (sweep !== null && sweep.summary.kind === "ok") {
      const { axes } = sweep.summary.value;
      for (const [setupId, outcome] of sweep.reports) {
        if (outcome.kind === "ok") {
          labels.set(setupId, setupName(outcome.value.setup, axes));
        }
      }
    }
  }
  if (chosen === undefined || labels.has(chosen)) {
    return labels;
  }
  const ran = newestFirst.find(
    (item) =>
      item.outcome.kind === "ok" &&
      item.outcome.value.ranking.some((entry) => entry.setupId === chosen)
  );
  if (ran === undefined || ran.outcome.kind !== "ok") {
    return labels;
  }
  const data = await loadSetupReport(ran.id, chosen);
  if (data?.outcome.kind === "ok") {
    labels.set(
      chosen,
      setupName(data.outcome.value.setup, ran.outcome.value.axes)
    );
  }
  return labels;
}

async function HistoryBody({
  choice,
  files,
  items,
}: {
  choice: HistoryChoice;
  files: readonly SweepFileOption[];
  items: readonly SweepListItem[];
}) {
  const inFile = items.filter((item) => sweepFileKey(item) === choice.file);
  const setups = historySetups(inFile);
  const picked =
    setups.find((setup) => setup.setupId === choice.setup) ?? setups[0];
  const labels = await setupLabels(inFile, picked?.setupId);
  const points =
    picked === undefined ? [] : setupHistoryPoints(picked.setupId, inFile);
  const charts = historyCharts(points);
  const always = alwaysFailedChecks(points);
  return (
    <Panel
      right={
        <AutoSubmitForm
          action="/"
          // A long setup name must not push the page wider on a phone.
          className="max-w-full min-w-0"
          key={`${choice.file ?? ""}|${picked?.setupId ?? ""}`}
          scroll={false}
        >
          {Object.entries(choice.hidden).map(([name, value]) => (
            <input key={name} name={name} type="hidden" value={value} />
          ))}
          <FilterSelect
            className="max-w-full"
            label="Setup"
            name="setup"
            options={setups.map((setup) => ({
              label: labels.get(setup.setupId) ?? setup.setupId,
              value: setup.setupId,
            }))}
            value={picked?.setupId ?? ""}
          />
          <FilterSelect
            label="Sweep file"
            name="setupfile"
            options={files.map((file) => ({
              label: file.key,
              value: file.key,
            }))}
            value={choice.file ?? ""}
          />
        </AutoSubmitForm>
      }
      tip={{ content: panelTip, label: "About this chart" }}
      title="One setup across sweeps"
    >
      {points.length === 0 ? (
        <p className="text-muted-foreground text-[13px]">
          No sweep of this sweep file has run this setup yet.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-7">
            {charts.map((chart) => (
              <div className="min-w-0 flex-[1_1_400px]" key={chart.id}>
                <div className="flex items-center text-[13px] font-semibold">
                  <h3>{chart.title}</h3>
                  <InfoTip label={`About ${chart.title}`}>{chart.help}</InfoTip>
                </div>
                {chart.points.length === 0 ? (
                  <p className="text-muted-foreground mt-3 text-[13px]">
                    No sweep has a score for this.
                  </p>
                ) : (
                  <SweepLineChart
                    chart={chart}
                    label={`${chart.title} across ${chart.points.length} ${chart.points.length === 1 ? "sweep" : "sweeps"}`}
                  />
                )}
              </div>
            ))}
          </div>
          <div className="border-line text-muted-foreground mt-2 flex flex-wrap items-start gap-x-3 gap-y-2 border-t pt-3 text-xs">
            <span className="flex w-[140px] flex-none items-center">
              Hard checks failed
              <InfoTip label="About the hard check row">
                {always.length > 0
                  ? `The hard checks this setup failed in each sweep. It failed ${always.join(" and ")} every time, so fix ${always.length === 1 ? "that" : "those"} before reading much into the scores.`
                  : "The hard checks this setup failed in each sweep."}
              </InfoTip>
            </span>
            <div className="grid min-w-0 flex-1 grid-cols-[repeat(auto-fit,minmax(110px,1fr))] gap-2">
              {points.map((point) => {
                const words = hardFailedWords(point.entry.hardFailed);
                const failedText = words === "" ? "None" : words;
                return (
                  <span key={point.sweepId}>
                    <b className="text-subtle-foreground block font-semibold">
                      {historyStamp(point)}
                    </b>
                    <span className={words === "" ? "text-pass" : "text-fail"}>
                      {failedText}
                    </span>
                  </span>
                );
              })}
            </div>
          </div>
        </>
      )}
    </Panel>
  );
}

/**
 * One setup's counted failures and rubric mean in each sweep of one sweep file,
 * and the hard checks it failed. The panel reads one report of the newest
 * sweep to name the setups, so it loads after the rest of the page.
 */
export function SetupHistory({
  choice,
  files,
  items,
}: {
  choice: HistoryChoice;
  files: readonly SweepFileOption[];
  items: readonly SweepListItem[];
}) {
  return (
    <Suspense fallback={<Skeleton className="h-[340px] rounded-xl" />}>
      <HistoryBody choice={choice} files={files} items={items} />
    </Suspense>
  );
}
