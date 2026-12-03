import { loadSetupReport } from "./load-reports.ts";
import type { CalibrationReport } from "./reports/calibration-report.ts";
import {
  calibrationLocation,
  readSample,
} from "./reports/calibration-store.ts";
import {
  type DisagreementRow,
  disagreementRows,
  disagreementTargets,
  type SampleLookup,
  sampleFileNames,
} from "./reports/judge-view.ts";

/** The calibration samples a report was made from, read from the calibration folder. A sample that is not there is left out. */
export async function loadSamples(
  report: Pick<CalibrationReport, "samples">
): Promise<SampleLookup[]> {
  const { dir } = calibrationLocation(process.env, process.cwd());
  const found = await Promise.all(
    report.samples.map(async (id): Promise<SampleLookup | undefined> => {
      for (const name of sampleFileNames(id)) {
        // biome-ignore lint/performance/noAwaitInLoops: a name is tried only when the one before it is not a sample
        const outcome = await readSample(dir, name);
        if (outcome.kind === "ok") {
          return { sample: outcome.value, sweepId: outcome.value.sampleId };
        }
      }
    })
  );
  return found.filter((entry) => entry !== undefined);
}

/** The report's disagreements, each linked to the Reader when its sweep holds the setup. */
export async function loadDisagreements(
  report: Pick<CalibrationReport, "disagreements" | "samples">
): Promise<DisagreementRow[]> {
  const samples = await loadSamples(report);
  const present = new Set<string>();
  await Promise.all(
    disagreementTargets(report, samples).map(async (target) => {
      const data = await loadSetupReport(target.sweepId, target.setupId);
      if (data?.outcome.kind === "ok") {
        present.add(`${target.sweepId}~${target.setupId}`);
      }
    })
  );
  return disagreementRows(report, samples, (sweepId, setupId) =>
    present.has(`${sweepId}~${setupId}`)
  );
}
