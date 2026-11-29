/**
 * The side files a pass writes beside its results file.
 *
 * Each pass records its results to one file (`SAGE_EVAL_RESULTS`). Beside it, the
 * pass may also write three run-folder files, named from that path:
 *
 *   chat.results.jsonl  ->  chat.turn-details.jsonl   one row for each Sage turn
 *                           chat.judge-calls.jsonl    one row for each judge or simulated-user call
 *                           chat.prompt-parts.jsonl   each prompt part's text, once per file, by hash
 *
 * `scripts/eval/report.ts` joins them into one details file for each setup and
 * person (`schema.ts`, section 7b). Without a results path nothing is written, so
 * a bare `eve eval` still runs. A row that cannot be written is reported and
 * dropped, and the eval goes on, because the results file holds what counts.
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

import {
  type JudgeCallRow,
  judgeCallRowSchema,
  type PromptPartRow,
  promptPartRowSchema,
  readPassEnv,
  type TurnDetailRow,
  turnDetailRowSchema,
} from "./schema.ts";
import { type TimedEvent, turnDetailsOf } from "./turn.ts";

export const TURN_DETAILS_SUFFIX = ".turn-details.jsonl";
export const JUDGE_CALLS_SUFFIX = ".judge-calls.jsonl";
export const PROMPT_PARTS_SUFFIX = ".prompt-parts.jsonl";

const RESULTS_SUFFIX = /\.results\.jsonl$/u;
const JSONL_SUFFIX = /\.jsonl$/u;
const lineBreakPattern = /\r?\n/u;
const PROMPT_HASH_LENGTH = 16;

/** The side files beside one results file. */
export interface SideFiles {
  judgeCalls: string;
  promptParts: string;
  turnDetails: string;
}

/** The side files of a results file: `chat.results.jsonl` gives `chat.turn-details.jsonl`, and so on. */
export function sideFilesOf(resultsPath: string): SideFiles {
  const stem = RESULTS_SUFFIX.test(resultsPath)
    ? resultsPath.replace(RESULTS_SUFFIX, "")
    : resultsPath.replace(JSONL_SUFFIX, "");
  return {
    judgeCalls: `${stem}${JUDGE_CALLS_SUFFIX}`,
    promptParts: `${stem}${PROMPT_PARTS_SUFFIX}`,
    turnDetails: `${stem}${TURN_DETAILS_SUFFIX}`,
  };
}

/** The results file this pass records to, or undefined when none is set. */
export function resultsPathOf(
  env: Readonly<Record<string, string | undefined>> = process.env
): string | undefined {
  return readPassEnv(env).results;
}

/** A short hash of a prompt part's text, as the prompt-part rows key it. */
export function promptHashOf(text: string): string {
  return createHash("sha256")
    .update(text)
    .digest("hex")
    .slice(0, PROMPT_HASH_LENGTH);
}

/**
 * Names the kind of failure for a warning, without its message, which can echo
 * a row's text into the log. This is only for the warnings. A judge-call row
 * keeps its call's error message in `error`, beside the prompt it already holds.
 */
function reasonOf(error: unknown): string {
  if (error instanceof Error) {
    const { code } = error as { code?: unknown };
    return typeof code === "string" ? code : error.name;
  }
  return "unknown error";
}

/** Appends one row. The row is checked against its schema first, and a failure is reported, never thrown. */
function appendLine(path: string, label: string, line: () => string): void {
  try {
    const text = line();
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${text}\n`, "utf8");
  } catch (error) {
    console.warn(
      `Could not write a ${label} row beside the results (${reasonOf(error)}).`
    );
  }
}

/** Records one Sage turn beside the results file. Nothing is written without a results path. */
export function writeTurnDetails(
  item: { itemId: string; repeat: number },
  turnIndex: number,
  events: readonly TimedEvent[],
  env: Readonly<Record<string, string | undefined>> = process.env
): void {
  const resultsPath = resultsPathOf(env);
  if (resultsPath === undefined) {
    return;
  }
  const details = turnDetailsOf(events);
  appendLine(sideFilesOf(resultsPath).turnDetails, "turn detail", () =>
    JSON.stringify(
      turnDetailRowSchema.parse({
        itemId: item.itemId,
        parts: details.parts,
        repeat: item.repeat,
        timeline: details.timeline,
        turnIndex,
      })
    )
  );
}

/** Records one judge or simulated-user call beside the results file at `resultsPath`. */
export function appendJudgeCall(resultsPath: string, row: JudgeCallRow): void {
  appendLine(sideFilesOf(resultsPath).judgeCalls, "judge call", () =>
    JSON.stringify(judgeCallRowSchema.parse(row))
  );
}

/** The hashes each prompt-parts file already has, so each text is written once per file in this process. */
const partsWritten = new Map<string, Set<string>>();

/** Records prompt parts beside the results file at `resultsPath`. A hash already written to that file is skipped. */
export function appendPromptParts(
  resultsPath: string,
  parts: readonly PromptPartRow[]
): void {
  const path = sideFilesOf(resultsPath).promptParts;
  let written = partsWritten.get(path);
  if (written === undefined) {
    written = new Set<string>();
    partsWritten.set(path, written);
  }
  for (const part of parts) {
    if (!written.has(part.hash)) {
      written.add(part.hash);
      appendLine(path, "prompt part", () =>
        JSON.stringify(promptPartRowSchema.parse(part))
      );
    }
  }
}

/**
 * The rows of one run-folder file, in file order. A missing file has none, and
 * a line that does not match its schema is reported and skipped, so a torn line
 * never costs the rows around it.
 */
function readRowsOf<T>(
  path: string,
  label: string,
  parse: (value: unknown) => T
): T[] {
  if (!existsSync(path)) {
    return [];
  }
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    console.warn(`Could not read ${label} rows (${reasonOf(error)}).`);
    return [];
  }
  const rows: T[] = [];
  for (const [offset, line] of raw.split(lineBreakPattern).entries()) {
    const trimmed = line.trim();
    if (trimmed.length > 0) {
      try {
        rows.push(parse(JSON.parse(trimmed)));
      } catch (error) {
        console.warn(
          `Skipping a ${label} row at line ${offset + 1} (${reasonOf(error)}).`
        );
      }
    }
  }
  return rows;
}

/** The turn-detail rows of a run-folder file. */
export function loadTurnDetails(path: string): TurnDetailRow[] {
  return readRowsOf(path, "turn detail", (value) =>
    turnDetailRowSchema.parse(value)
  );
}

/** The judge-call rows of a run-folder file. */
export function loadJudgeCalls(path: string): JudgeCallRow[] {
  return readRowsOf(path, "judge call", (value) =>
    judgeCallRowSchema.parse(value)
  );
}

/** The prompt-part rows of a run-folder file. */
export function loadPromptParts(path: string): PromptPartRow[] {
  return readRowsOf(path, "prompt part", (value) =>
    promptPartRowSchema.parse(value)
  );
}
