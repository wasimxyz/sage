import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import {
  type CalibrationSample,
  gradesFileName,
  type HumanGrade,
  parseCalibrationSample,
  parseGrades,
  sampleFilePattern,
  upsertGradeText,
  validateGradeInput,
} from "./calibration.ts";
import {
  contentLocation,
  guardWritePath,
  isSet,
  writeQueue,
  writeTextFile,
} from "./save-guard.ts";
import type { ParseOutcome } from "./sweep-types.ts";

// The files behind the grading form: the samples to read, and grades.jsonl to
// write. Saving is allowed only under `next dev`, and only inside the repo, or
// inside the eval content folder when `SAGE_EVAL_CONTENT` puts it elsewhere.

export const calibrationEnv = "SAGE_EVAL_CALIBRATION";

/**
 * The calibration folder of the eval content: `agent/evals/content/calibration`
 * next to the dashboard, or `calibration` in the folder `SAGE_EVAL_CONTENT` names,
 * or the folder in `SAGE_EVAL_CALIBRATION`. `repoRoot` is the folder the grades
 * file must stay inside: the content folder when `SAGE_EVAL_CONTENT` names one,
 * else the repo.
 */
export function calibrationLocation(
  env: Readonly<Record<string, string | undefined>>,
  cwd: string
): { dir: string; repoRoot: string } {
  const { contentDir, repoRoot } = contentLocation(env, cwd);
  const override = env[calibrationEnv];
  const dir = isSet(override)
    ? resolve(cwd, override)
    : join(contentDir, "calibration");
  return { dir, repoRoot };
}

export type SaveGuard =
  | { gradesPath: string; ok: true }
  | { ok: false; reason: string };

export interface SaveGuardInput {
  /** The folder that holds the samples and grades.jsonl. */
  dir: string;
  /** `process.env.NODE_ENV`. Only `development`, which is what `next dev` sets, may save. */
  nodeEnv: string | undefined;
  repoRoot: string;
}

/**
 * Decides whether grades may be written, and where. It refuses in any build
 * but `next dev`, and when the path, after links are followed, is outside the
 * repo. The grades file itself is checked too, so a link named grades.jsonl
 * cannot point elsewhere.
 */
export async function guardGradesPath(
  input: SaveGuardInput
): Promise<SaveGuard> {
  const guard = await guardWritePath({
    filePath: join(input.dir, gradesFileName),
    nodeEnv: input.nodeEnv,
    refusals: {
      outside: "The grades file is outside the repo, so it was not written.",
      production: "Grades save only under make eval-dashboard-dev.",
    },
    repoRoot: input.repoRoot,
  });
  return guard.ok ? { gradesPath: guard.path, ok: true } : guard;
}

/** Sample file names in the folder, the newest name first. A missing folder gives none. */
export async function listSampleFiles(dir: string): Promise<string[]> {
  try {
    const names = await readdir(dir);
    return names
      .filter((name) => sampleFilePattern.test(name))
      .sort((a, b) => b.localeCompare(a));
  } catch {
    return [];
  }
}

export async function readSample(
  dir: string,
  fileName: string
): Promise<ParseOutcome<CalibrationSample>> {
  if (!sampleFilePattern.test(fileName)) {
    return { kind: "invalid", message: "That is not a sample file name." };
  }
  try {
    return parseCalibrationSample(await readFile(join(dir, fileName), "utf8"));
  } catch {
    return { kind: "invalid", message: "Could not read the sample file." };
  }
}

async function readText(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return "";
  }
}

/** Every human grade in the folder's grades.jsonl. A missing file gives none. */
export async function readGrades(dir: string): Promise<HumanGrade[]> {
  return parseGrades(await readText(join(dir, gradesFileName)));
}

export interface SaveRequest {
  dir: string;
  input: unknown;
  nodeEnv: string | undefined;
  /** Used as `gradedAt`. */
  now: Date;
  repoRoot: string;
  sampleFile: string;
}

export type SaveResult =
  | { gradedAt: string; ok: true }
  | { ok: false; reason: string };

// One write at a time, so two quick saves cannot read the same old file.
const queue = writeQueue();

async function writeGrade(
  gradesPath: string,
  grade: HumanGrade
): Promise<void> {
  await writeTextFile(
    gradesPath,
    upsertGradeText(await readText(gradesPath), grade)
  );
}

/** Saves one item's grade into grades.jsonl, after the guard and the input check. */
export function saveGrade(request: SaveRequest): Promise<SaveResult> {
  const run = async (): Promise<SaveResult> => {
    const guard = await guardGradesPath(request);
    if (!guard.ok) {
      return guard;
    }
    const sample = await readSample(request.dir, request.sampleFile);
    if (sample.kind !== "ok") {
      return { ok: false, reason: sample.message };
    }
    const checked = validateGradeInput(sample.value, request.input);
    if (!checked.ok) {
      return checked;
    }
    const gradedAt = request.now.toISOString();
    await writeGrade(guard.gradesPath, { ...checked.grade, gradedAt });
    return { gradedAt, ok: true };
  };
  return queue(run).catch(
    (): SaveResult => ({
      ok: false,
      reason: "Could not write the grades file.",
    })
  );
}
