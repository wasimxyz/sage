import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import {
  contentLocation,
  guardWritePath,
  isSet,
  writeQueue,
  writeTextFile,
} from "./save-guard.ts";
import type { SetupReport } from "./sweep-types.ts";
import {
  marksFileName,
  parseMarks,
  removeMarkText,
  type TrainingMark,
  upsertMarksText,
} from "./training.ts";

// The file behind the training pages: marks.jsonl, and the prompt files an
// export reads. Saving is allowed only under `next dev`, and only inside the
// repo, or inside the eval content folder when `SAGE_EVAL_CONTENT` puts it
// elsewhere. The marks are about replies of the made-up eval people, never
// about a real journal.

export const trainingEnv = "SAGE_EVAL_TRAINING";

export interface TrainingLocation {
  /** The eval content folder, where `prompts/` is. */
  contentDir: string;
  /** The folder that holds marks.jsonl. */
  dir: string;
  /** The repo, where the live Chat prompt is. */
  repoDir: string;
  /** The folder the marks file must stay inside. */
  repoRoot: string;
}

/**
 * The training folder of the eval content: `agent/evals/content/training` next
 * to the dashboard, or `training` in the folder `SAGE_EVAL_CONTENT` names, or
 * the folder in `SAGE_EVAL_TRAINING`.
 */
export function trainingLocation(
  env: Readonly<Record<string, string | undefined>>,
  cwd: string
): TrainingLocation {
  const { contentDir, repoDir, repoRoot } = contentLocation(env, cwd);
  const override = env[trainingEnv];
  const dir = isSet(override)
    ? resolve(cwd, override)
    : join(contentDir, "training");
  return { contentDir, dir, repoDir, repoRoot };
}

/** The marks in the folder's marks.jsonl, or `undefined` when there is no file to read. */
export async function readMarksFile(
  dir: string
): Promise<TrainingMark[] | undefined> {
  try {
    return parseMarks(await readFile(join(dir, marksFileName), "utf8"));
  } catch {
    // No marks file yet, or one that cannot be read.
  }
}

/** Every mark in the folder's marks.jsonl. A missing file gives none. */
export async function readMarks(dir: string): Promise<TrainingMark[]> {
  return (await readMarksFile(dir)) ?? [];
}

async function readText(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return "";
  }
}

export interface MarksGuardInput {
  /** The folder that holds marks.jsonl. */
  dir: string;
  /** `process.env.NODE_ENV`. Only `development`, which is what `next dev` sets, may save. */
  nodeEnv: string | undefined;
  repoRoot: string;
}

export type MarksGuard =
  | { marksPath: string; ok: true }
  | { ok: false; reason: string };

export const marksProductionRefusal =
  "Marking saves only under make eval-dashboard-dev.";

/**
 * Decides whether marks may be written, and where. It refuses in any build but
 * `next dev`, and when the path, after links are followed, is outside the repo.
 * The marks file itself is checked too, so a link named marks.jsonl cannot
 * point elsewhere.
 */
export async function guardMarksPath(
  input: MarksGuardInput
): Promise<MarksGuard> {
  const guard = await guardWritePath({
    filePath: join(input.dir, marksFileName),
    nodeEnv: input.nodeEnv,
    refusals: {
      outside: "The marks file is outside the repo, so it was not written.",
      production: marksProductionRefusal,
    },
    repoRoot: input.repoRoot,
  });
  return guard.ok ? { marksPath: guard.path, ok: true } : guard;
}

export interface WriteMarksRequest extends MarksGuardInput {
  marks: readonly TrainingMark[];
}

export type WriteMarksResult = { ok: false; reason: string } | { ok: true };

// One write at a time, so two quick saves cannot read the same old file.
const queue = writeQueue();

/** Saves marks into marks.jsonl, after the guard. A mark for a reply that has one replaces it. */
export function saveMarks(
  request: WriteMarksRequest
): Promise<WriteMarksResult> {
  const run = async (): Promise<WriteMarksResult> => {
    const guard = await guardMarksPath(request);
    if (!guard.ok) {
      return guard;
    }
    await writeTextFile(
      guard.marksPath,
      upsertMarksText(await readText(guard.marksPath), request.marks)
    );
    return { ok: true };
  };
  return queue(run).catch(
    (): WriteMarksResult => ({
      ok: false,
      reason: "Could not write the marks file.",
    })
  );
}

export interface RemoveMarkRequest extends MarksGuardInput {
  id: string;
}

/** Removes the mark of one reply, after the guard. A reply with no mark is already unmarked. */
export function removeMark(
  request: RemoveMarkRequest
): Promise<WriteMarksResult> {
  const run = async (): Promise<WriteMarksResult> => {
    const guard = await guardMarksPath(request);
    if (!guard.ok) {
      return guard;
    }
    const before = await readText(guard.marksPath);
    const after = removeMarkText(before, request.id);
    if (after !== before) {
      await writeTextFile(guard.marksPath, after);
    }
    return { ok: true };
  };
  return queue(run).catch(
    (): WriteMarksResult => ({
      ok: false,
      reason: "Could not write the marks file.",
    })
  );
}

// --- the Chat prompt of a report ---------------------------------------------

const promptNamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const baselinePrompt = "baseline";

/** A short fingerprint of text. It is how the runner names a prompt in a report: the first 12 hex digits of its sha256. */
export function sha12(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

/**
 * The text of the Chat prompt a report was run with, or `undefined` when it
 * cannot be told. `baseline` is the live instructions in `agent/agent/`, and any
 * other prompt is `prompts/<name>.md` in the eval content. The file counts only
 * when its sha matches the one the report holds, so a prompt edited since the
 * sweep never ends up in an export as the one the reply was written with.
 */
export async function readSystemPrompt(
  location: Pick<TrainingLocation, "contentDir" | "repoDir">,
  report: Pick<SetupReport, "promptShas" | "setup">
): Promise<string | undefined> {
  const name = report.setup.prompt;
  if (name !== baselinePrompt && !promptNamePattern.test(name)) {
    return;
  }
  const path =
    name === baselinePrompt
      ? join(location.repoDir, "agent", "agent", "instructions.md")
      : join(location.contentDir, "prompts", `${name}.md`);
  try {
    const found = await readFile(path, "utf8");
    return sha12(found) === report.promptShas.chat ? found : undefined;
  } catch {
    // No such prompt file.
  }
}
