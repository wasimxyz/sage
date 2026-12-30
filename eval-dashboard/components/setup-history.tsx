import { Suspense } from "react";

import { AutoSubmitForm } from "@/components/filter-form";
import { FilterSelect } from "@/components/filter-select";
import { SweepLineChart } from "@/components/history-chart";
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
  "A setup keeps the same id in every sweep, so you can follow it over time. Each point is one sweep with the same sweep file. A sweep that grades few replies can swing a lot, so a big change can be noise. Hover a point for its date and value.";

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
        <p className="text-muted-foreground">
          No sweep of this sweep file has run this setup yet.
        </p>
      ) : (
        <>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(400px,100%),1fr))] gap-6">
            {charts.map((chart) => (
              <div className="flex min-w-0 flex-col gap-2" key={chart.id}>
                <h3 className="font-semibold">
                  {chart.title}
                  <span className="text-muted-foreground font-normal">
                    {" "}
                    · {chart.help}
                  </span>
                </h3>
                {chart.points.length === 0 ? (
                  <p className="text-muted-foreground">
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
          <div className="border-line flex flex-col gap-2 border-t pt-4 text-xs">
            <h3 className="text-muted-foreground">Must-pass checks failed</h3>
            <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(120px,100%),1fr))] gap-2">
              {points.map((point) => {
                const words = hardFailedWords(point.entry.hardFailed);
                return (
                  <li className="flex flex-col gap-1" key={point.sweepId}>
                    <span className="font-semibold">{historyStamp(point)}</span>
                    <span
                      className={
                        words === "" ? "text-pass" : "text-fail-strong"
                      }
                    >
                      {words || "None"}
                    </span>
                  </li>
                );
              })}
            </ul>
            {always.length > 0 ? (
              <p className="text-muted-foreground">
                It failed {always.join(" and ")} every time.
              </p>
            ) : null}
          </div>
        </>
      )}
    </Panel>
  );
}

/**
 * One setup's failure rate and quality score in each sweep of one sweep file,
 * and the must-pass checks it failed. The panel reads one report of the newest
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
