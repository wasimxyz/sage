import { loadSweepList } from "./load-reports.ts";
import {
  draftFromGrade,
  type GradeDraft,
  gradesBySample,
  sampleProgress,
} from "./reports/calibration.ts";
import {
  calibrationLocation,
  listSampleFiles,
  readGrades,
  readSample,
} from "./reports/calibration-store.ts";
import { type SweepLink, sweepLinks } from "./reports/sweep-view.ts";
import { readMarksFile, trainingLocation } from "./reports/training-store.ts";

/** How many sweeps the Sweeps menu lists. */
const shownSweeps = 5;

/** What the sidebar shows besides its fixed links. */
export interface SidebarData {
  /** Replies you graded and replies in the newest sample. Missing outside `make eval-dashboard-dev`, or with no sample. */
  gradeProgress?: { done: number; total: number };
  /** The five newest sweeps, newest first. */
  sweeps: SweepLink[];
  /** The marks in the training file. Missing when there is no marks file to read. */
  trainingCount?: number;
}

/** How many replies are marked, or nothing when there is no marks file to read. */
async function loadTrainingCount(): Promise<number | undefined> {
  try {
    const { dir } = trainingLocation(process.env, process.cwd());
    return (await readMarksFile(dir))?.length;
  } catch {
    // A marks file that cannot be read shows no count.
  }
}

/** Done and total of the newest calibration sample, or nothing when there is none to read. */
export async function loadGradeProgress(): Promise<
  SidebarData["gradeProgress"]
> {
  try {
    const { dir } = calibrationLocation(process.env, process.cwd());
    const [file] = await listSampleFiles(dir);
    if (file === undefined) {
      return;
    }
    const [parsed, grades] = await Promise.all([
      readSample(dir, file),
      readGrades(dir),
    ]);
    if (parsed.kind !== "ok") {
      return;
    }
    const saved = gradesBySample(grades, parsed.value.sampleId);
    const drafts: Record<string, GradeDraft> = {};
    for (const item of parsed.value.items) {
      const grade = saved.get(item.id);
      if (grade !== undefined) {
        drafts[item.id] = draftFromGrade(grade);
      }
    }
    const { done, total } = sampleProgress(parsed.value, drafts);
    return { done, total };
  } catch {
    // A sample that cannot be read shows no count.
  }
}

/** The sidebar's data. A report folder that cannot be read leaves the list empty, so a page can still show its own error. */
export async function loadSidebarData(): Promise<SidebarData> {
  const [sweeps, gradeProgress, trainingCount] = await Promise.all([
    loadSweepList().catch(() => []),
    process.env.NODE_ENV === "development"
      ? loadGradeProgress()
      : Promise.resolve(undefined),
    loadTrainingCount(),
  ]);
  return {
    gradeProgress,
    sweeps: sweepLinks(sweeps).slice(0, shownSweeps),
    trainingCount,
  };
}
