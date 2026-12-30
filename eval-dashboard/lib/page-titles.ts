import { loadSetupReport, loadSweepList } from "./load-reports.ts";
import { setupCrumb, sweepIdName, sweepLabels } from "./reports/sweep-view.ts";

/**
 * A sweep's name for a browser tab, such as "qwen3.5:9b · Screen, Dec 1". The
 * loaders keep their result for the request, so this reads nothing twice. When
 * the reports cannot be read, the page shows the error and the tab still gets
 * the name in the id.
 */
export async function sweepTitle(sweepId: string): Promise<string> {
  const sweeps = await loadSweepList().catch(() => []);
  return sweepLabels(sweeps).get(sweepId) ?? sweepIdName(sweepId);
}

/** A setup's tab: its sweep's name, then the settings that tell it from the sweep's other setups. */
export async function setupTitle(
  sweepId: string,
  setupId: string
): Promise<string> {
  const [name, sweeps, data] = await Promise.all([
    sweepTitle(sweepId),
    loadSweepList().catch(() => []),
    loadSetupReport(sweepId, setupId).catch(() => null),
  ]);
  if (data?.outcome.kind !== "ok") {
    return name;
  }
  const summary = sweeps.find((sweep) => sweep.id === sweepId)?.outcome;
  const settings = setupCrumb(
    data.outcome.value.setup,
    summary?.kind === "ok" ? summary.value : undefined
  );
  return settings === undefined ? name : `${name} · ${settings}`;
}
