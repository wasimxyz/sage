// Where each pass leaves its rows, and how the runner reads them back.
//
//   <runDir>/dream/<dreamKeyId>/<person>/person.results.jsonl     person pass
//   <runDir>/setups/<setupId>/<person>/transcripts.jsonl            chat pass writes, grade pass reads
//   <runDir>/setups/<setupId>/<person>/chat.results.jsonl           chat pass
//   <runDir>/setups/<setupId>/<person>/grade.results.jsonl          grade pass
//
// Every pass has its own results file, so two grade processes never append to
// the same one. Logs sit beside them.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import {
  loadJudgeCalls,
  loadPromptParts,
  loadTurnDetails,
  sideFilesOf,
} from "../../evals/lib/details.ts";
import {
  loadRecordedResults,
  type RecordedEvalResult,
} from "../../evals/lib/recorder.ts";
import {
  itemIdFor,
  type JudgeCallRow,
  type PromptPartRow,
  parseTranscriptRow,
  type TranscriptRow,
  type TurnDetailRow,
} from "../../evals/lib/schema.ts";
import type { PassName } from "./plan.ts";
import type { PassRow } from "./report.ts";

const lineBreakPattern = /\r?\n/u;

export function personPassDir(
  runDir: string,
  dreamKeyId: string,
  person: string
): string {
  return join(runDir, "dream", dreamKeyId, person);
}

export function setupPersonDir(
  runDir: string,
  setupId: string,
  person: string
): string {
  return join(runDir, "setups", setupId, person);
}

export interface PassFiles {
  dir: string;
  /** The judge and simulated-user calls, beside the results (`details.ts`). */
  judgeCalls: string;
  log: string;
  /** The prompt parts those calls sent, beside the results. */
  promptParts: string;
  results: string;
  transcripts: string;
  /** The Chat turns, beside the results. Only the chat pass writes them. */
  turnDetails: string;
}

export function personPassFiles(
  runDir: string,
  dreamKeyId: string,
  person: string
): PassFiles {
  const dir = personPassDir(runDir, dreamKeyId, person);
  const results = join(dir, "person.results.jsonl");
  return {
    dir,
    log: join(dir, "person.log"),
    results,
    ...sideFilesOf(results),
    // The person pass does not write transcripts. The path exists so the
    // pass environment is complete.
    transcripts: join(dir, "transcripts.jsonl"),
  };
}

export function setupPassFiles(
  runDir: string,
  setupId: string,
  person: string,
  pass: "chat" | "grade"
): PassFiles {
  const dir = setupPersonDir(runDir, setupId, person);
  const results = join(dir, `${pass}.results.jsonl`);
  return {
    dir,
    log: join(dir, `${pass}.log`),
    results,
    ...sideFilesOf(results),
    transcripts: join(dir, "transcripts.jsonl"),
  };
}

/**
 * Records a setup whose chat pass could not start, such as a model that will
 * not load. The row is a failed chat item with an error, which the report
 * shows as a failed "Turn works" with the message as its reason.
 */
export function recordSetupFailure(
  resultsPath: string,
  failure: { message: string; person: string; setupId: string }
): void {
  const itemId = itemIdFor(failure.person, "chat", "setup");
  const now = new Date().toISOString();
  const row: RecordedEvalResult = {
    assertions: [],
    completedAt: now,
    error: failure.message,
    id: itemId,
    metadata: {
      itemId,
      kind: "chat",
      person: failure.person,
      repeat: 1,
      setupId: failure.setupId,
    },
    startedAt: now,
    verdict: "failed",
  };
  mkdirSync(dirname(resultsPath), { recursive: true });
  appendFileSync(resultsPath, `${JSON.stringify(row)}\n`, "utf8");
}

function readRows(path: string): RecordedEvalResult[] {
  if (!existsSync(path)) {
    return [];
  }
  try {
    return loadRecordedResults(path);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`Could not read ${path}: ${message}`);
    return [];
  }
}

/** The transcript rows in a file. A line that is not a valid row is reported and skipped. */
export function readTranscripts(path: string): TranscriptRow[] {
  if (!existsSync(path)) {
    return [];
  }
  const rows: TranscriptRow[] = [];
  const lines = readFileSync(path, "utf8").split(lineBreakPattern);
  for (const [offset, line] of lines.entries()) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continue;
    }
    try {
      rows.push(
        parseTranscriptRow(JSON.parse(trimmed), `${path}:${offset + 1}`)
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(
        `Skipping a transcript row in ${path}:${offset + 1}: ${message}`
      );
    }
  }
  return rows;
}

/** The side rows one person's passes wrote for a setup. */
export interface PersonDetailRows {
  judgeCalls: JudgeCallRow[];
  person: string;
  promptParts: PromptPartRow[];
  turnDetails: TurnDetailRow[];
}

export interface SetupData {
  /** The side rows of each person that has any, for the details files. */
  details: PersonDetailRows[];
  rows: PassRow[];
  transcripts: TranscriptRow[];
}

/** One person's side rows across the passes that ran. Undefined when none of them wrote any. */
function detailRowsOf(
  person: string,
  passes: readonly PassFiles[]
): PersonDetailRows | undefined {
  const detail: PersonDetailRows = {
    judgeCalls: passes.flatMap((files) => loadJudgeCalls(files.judgeCalls)),
    person,
    promptParts: passes.flatMap((files) => loadPromptParts(files.promptParts)),
    turnDetails: passes.flatMap((files) => loadTurnDetails(files.turnDetails)),
  };
  const written =
    detail.judgeCalls.length > 0 ||
    detail.promptParts.length > 0 ||
    detail.turnDetails.length > 0;
  return written ? detail : undefined;
}

/**
 * Everything the passes recorded for one setup across the given people: the
 * person pass for its Dream snapshot, and the chat and grade passes for it.
 */
export function collectSetupData(
  runDir: string,
  setup: { dreamKeyId: string; setupId: string },
  people: readonly string[]
): SetupData {
  const rows: PassRow[] = [];
  const transcripts: TranscriptRow[] = [];
  const details: PersonDetailRows[] = [];
  const add = (pass: PassName, path: string): void => {
    for (const row of readRows(path)) {
      rows.push({ pass, row });
    }
  };
  for (const person of people) {
    const personFiles = personPassFiles(runDir, setup.dreamKeyId, person);
    add("person", personFiles.results);
    const chat = setupPassFiles(runDir, setup.setupId, person, "chat");
    add("chat", chat.results);
    const grade = setupPassFiles(runDir, setup.setupId, person, "grade");
    add("grade", grade.results);
    transcripts.push(...readTranscripts(chat.transcripts));
    const detail = detailRowsOf(person, [personFiles, chat, grade]);
    if (detail !== undefined) {
      details.push(detail);
    }
  }
  return { details, rows, transcripts };
}
