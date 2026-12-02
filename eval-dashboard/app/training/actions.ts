"use server";

import { refresh } from "next/cache";

import type { TrainingResult } from "@/components/reader-training";
import { loadSetupReport } from "@/lib/load-reports";
import type { SetupReport } from "@/lib/reports/sweep-types.ts";
import {
  buildComparePair,
  buildFixedPairs,
  buildReaderMark,
  buildSuggestedMark,
  type MarkBuild,
  markId,
  markTypes,
  type TrainingMark,
} from "@/lib/reports/training.ts";
import { removeMark, saveMarks } from "@/lib/reports/training-store.ts";
import {
  canMark,
  markingDisabledReason,
  trainingFolder,
} from "@/lib/training-data.ts";

// The server actions behind the marking buttons. Each one checks the reply
// against the loaded report before it saves, so a request that does not come
// from a page writes nothing. The store checks that saving is allowed at all:
// only under `make eval-dashboard-dev`, and only inside the repo.

/** An item of a setup report. */
interface ItemWhere {
  itemId: string;
  repeat: number;
  setupId: string;
  sweepId: string;
}

/** Two setups, A from the sweep in the route and B from `bsweep` or the same sweep. */
interface CompareWhere {
  a: string;
  b: string;
  bsweep?: string;
  sweepId: string;
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isWhole(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function isItemWhere(value: unknown): value is ItemWhere {
  if (!isRecord(value)) {
    return false;
  }
  const where = value;
  return (
    isText(where.sweepId) &&
    isText(where.setupId) &&
    isText(where.itemId) &&
    isWhole(where.repeat)
  );
}

function isCompareWhere(value: unknown): value is CompareWhere {
  if (!isRecord(value)) {
    return false;
  }
  const where = value;
  return (
    isText(where.sweepId) &&
    isText(where.a) &&
    isText(where.b) &&
    (where.bsweep === undefined || isText(where.bsweep))
  );
}

const notUnderstood = "That request was not understood.";
const refused: TrainingResult = { message: notUnderstood, ok: false };

async function reportOf(
  sweepId: string,
  setupId: string
): Promise<SetupReport | undefined> {
  const data = await loadSetupReport(sweepId, setupId);
  return data?.outcome.kind === "ok" ? data.outcome.value : undefined;
}

async function write(marks: readonly TrainingMark[]): Promise<TrainingResult> {
  const { dir, repoRoot } = trainingFolder();
  const result = await saveMarks({
    dir,
    marks,
    nodeEnv: process.env.NODE_ENV,
    repoRoot,
  });
  if (!result.ok) {
    return { message: result.reason, ok: false };
  }
  // The sidebar's count and the page's own marks are read again.
  refresh();
  return { ok: true };
}

async function saveBuilt(
  where: ItemWhere,
  build: (report: SetupReport) => MarkBuild
): Promise<TrainingResult> {
  if (!canMark()) {
    return { message: markingDisabledReason() ?? "", ok: false };
  }
  const report = await reportOf(where.sweepId, where.setupId);
  if (report === undefined) {
    return { message: "The report for this setup was not found.", ok: false };
  }
  const built = build(report);
  return built.ok
    ? await write([built.mark])
    : { message: built.message, ok: false };
}

/** Marks one Sage reply from the reader. A pair needs `better`, the reply to prefer. */
export async function saveReaderMark(
  where: ItemWhere,
  input: { better?: string; turn: number; type: string }
): Promise<TrainingResult> {
  if (!(isItemWhere(where) && isRecord(input))) {
    return refused;
  }
  const type = markTypes.find((candidate) => candidate === input.type);
  if (type === undefined || !isWhole(input.turn)) {
    return refused;
  }
  const better = typeof input.better === "string" ? input.better : undefined;
  return await saveBuilt(where, (report) =>
    buildReaderMark({
      better,
      itemId: where.itemId,
      now: new Date(),
      repeat: where.repeat,
      report,
      source: "reader",
      turn: input.turn,
      type,
    })
  );
}

/** Takes the mark off one reply. */
export async function clearReaderMark(
  where: ItemWhere,
  turn: number
): Promise<TrainingResult> {
  if (!(isItemWhere(where) && isWhole(turn))) {
    return refused;
  }
  return await unmarkReply(markId({ ...where, turn }));
}

/** Takes a mark off by its id, as the Training page's Unmark does. */
export async function unmarkReply(id: string): Promise<TrainingResult> {
  if (!isText(id)) {
    return refused;
  }
  const { dir, repoRoot } = trainingFolder();
  const result = await removeMark({
    dir,
    id,
    nodeEnv: process.env.NODE_ENV,
    repoRoot,
  });
  if (!result.ok) {
    return { message: result.reason, ok: false };
  }
  refresh();
  return { ok: true };
}

/** Saves a suggested reply as a good example. */
export async function acceptSuggestion(
  where: ItemWhere,
  turn: number
): Promise<TrainingResult> {
  if (!(isItemWhere(where) && isWhole(turn))) {
    return refused;
  }
  return await saveBuilt(where, (report) =>
    buildSuggestedMark({
      itemId: where.itemId,
      now: new Date(),
      repeat: where.repeat,
      report,
      turn,
    })
  );
}

async function comparedReports(where: CompareWhere) {
  const [a, b] = await Promise.all([
    reportOf(where.sweepId, where.a),
    reportOf(where.bsweep ?? where.sweepId, where.b),
  ]);
  return a === undefined || b === undefined ? undefined : { a, b };
}

/** Saves the first reply of both sides of one item as a pair, preferring the side that passed. */
export async function saveComparePair(
  where: CompareWhere,
  input: { itemId: string; prefer: string; repeat: number }
): Promise<TrainingResult> {
  if (!(isCompareWhere(where) && isRecord(input))) {
    return refused;
  }
  const prefer =
    input.prefer === "a" || input.prefer === "b" ? input.prefer : undefined;
  if (prefer === undefined || !isText(input.itemId) || !isWhole(input.repeat)) {
    return refused;
  }
  if (!canMark()) {
    return { message: markingDisabledReason() ?? "", ok: false };
  }
  const reports = await comparedReports(where);
  if (reports === undefined) {
    return { message: "A report for these setups was not found.", ok: false };
  }
  const built = buildComparePair({
    ...reports,
    itemId: input.itemId,
    now: new Date(),
    prefer,
    repeat: input.repeat,
  });
  return built.ok
    ? await write([built.mark])
    : { message: built.message, ok: false };
}

/** Saves every item listed under Fixed as a pair that prefers B. */
export async function saveFixedPairs(
  where: CompareWhere
): Promise<{ ok: true; saved: number } | { message: string; ok: false }> {
  if (!isCompareWhere(where)) {
    return { message: notUnderstood, ok: false };
  }
  if (!canMark()) {
    return { message: markingDisabledReason() ?? "", ok: false };
  }
  const reports = await comparedReports(where);
  if (reports === undefined) {
    return { message: "A report for these setups was not found.", ok: false };
  }
  const marks = buildFixedPairs({ ...reports, now: new Date() });
  if (marks.length === 0) {
    return {
      message: "No item was fixed with a reply on both sides.",
      ok: false,
    };
  }
  const result = await write(marks);
  return result.ok
    ? { ok: true, saved: marks.length }
    : { message: result.message, ok: false };
}
