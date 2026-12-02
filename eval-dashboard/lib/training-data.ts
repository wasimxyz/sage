import { loadSetupReport } from "./load-reports.ts";
import type { SetupReport } from "./reports/sweep-types.ts";
import type { ReplyRef, TrainingMark } from "./reports/training.ts";
import {
  marksProductionRefusal,
  readSystemPrompt,
  type TrainingLocation,
  trainingLocation,
} from "./reports/training-store.ts";

// What the training pages, the actions, and the export route share on the
// server: where the marks are, whether marking is allowed, and the reports the
// marks point at.

export function trainingFolder(): TrainingLocation {
  return trainingLocation(process.env, process.cwd());
}

/** Marking saves only under `next dev`, which `make eval-dashboard-dev` runs. */
export function canMark(): boolean {
  return process.env.NODE_ENV === "development";
}

/** Why the buttons are off, or nothing when they work. */
export function markingDisabledReason(): string | undefined {
  return canMark() ? undefined : marksProductionRefusal;
}

export function reportKey(sweepId: string, setupId: string): string {
  return `${sweepId}~${setupId}`;
}

/** The setup reports the marks point at, by `reportKey`. A report that is missing or does not read is left out. */
export async function loadMarkReports(
  marks: readonly TrainingMark[]
): Promise<Map<string, SetupReport>> {
  const wanted = new Map<string, Pick<ReplyRef, "setupId" | "sweepId">>();
  for (const mark of marks) {
    wanted.set(reportKey(mark.sweepId, mark.setupId), mark);
    if (mark.against !== undefined) {
      wanted.set(
        reportKey(mark.against.sweepId, mark.against.setupId),
        mark.against
      );
    }
  }
  const loaded = await Promise.all(
    [...wanted.entries()].map(async ([key, ref]) => {
      const data = await loadSetupReport(ref.sweepId, ref.setupId);
      return data?.outcome.kind === "ok"
        ? ([key, data.outcome.value] as const)
        : undefined;
    })
  );
  return new Map(loaded.filter((entry) => entry !== undefined));
}

/** The Chat prompt of each report whose prompt file still matches the report's sha, by `reportKey`. */
export async function loadSystemPrompts(
  reports: ReadonlyMap<string, SetupReport>
): Promise<Map<string, string | undefined>> {
  const location = trainingFolder();
  const entries = await Promise.all(
    [...reports.entries()].map(
      async ([key, report]) =>
        [key, await readSystemPrompt(location, report)] as const
    )
  );
  return new Map(entries);
}
