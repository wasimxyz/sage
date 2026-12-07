// About you for a setup with `about: all`: every suggestion Dream made is
// added before Chat runs, the way a person clicks Add on each one.
//
// The runner reads the suggestions from the unit's `app.db`, read-only, and
// pins them through the `memory.topicSave` bridge command. The Dream snapshot
// stays as Dream left it, so each unit pins again after it restores one.

import { writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { requireOk } from "../../evals/lib/bridge.ts";
import { automationAt, callBridge } from "../automation.ts";

/**
 * Most lines one `memory.topicSave` pins. The store runs at most 64
 * statements in one write, and each pinned line is one.
 */
export const PIN_CHUNK = 60;

/** The file in the person's run folder that lists the lines a unit pinned. */
export const ABOUT_PINS_FILE = "about-pins.json";

/**
 * The ids of the About you suggestions Dream left: Dream's lines with no
 * topic that are neither added nor hidden. Opens the file read-only.
 */
export function aboutSuggestionIds(dbPath: string): number[] {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const rows = db
      .prepare(
        "SELECT id FROM topic_line WHERE topic_id IS NULL AND origin = 'dream' AND pinned = 0 AND hidden = 0 ORDER BY id"
      )
      .all() as Record<string, unknown>[];
    return rows.map((row) => Number(row.id));
  } finally {
    db.close();
  }
}

/** Sends one bridge command and returns Sage's answer. */
export type BridgeSend = (
  command: string,
  payload: Record<string, unknown>,
  id: string
) => Record<string, unknown>;

/**
 * Adds the lines to About you through `memory.topicSave`, in chunks the store
 * takes in one write. Throws when Sage refuses a chunk.
 */
export function pinAboutYou(
  automationCwd: string,
  ids: readonly number[],
  send?: BridgeSend
): void {
  const automation = automationAt(automationCwd);
  const call: BridgeSend =
    send ??
    ((command, payload, id) => callBridge(automation, command, payload, id));
  // A new id each run, so an answer left from an earlier run never matches.
  const stamp = `${process.pid}-${Date.now()}`;
  for (let start = 0; start < ids.length; start += PIN_CHUNK) {
    const chunk = ids.slice(start, start + PIN_CHUNK);
    const response = call(
      "memory.topicSave",
      { id: 0, pinLines: chunk },
      `eval-about-${stamp}-${start / PIN_CHUNK + 1}`
    );
    requireOk(response, "memory.topicSave");
  }
}

export interface PinAllInput {
  automationCwd: string;
  dbPath: string;
  /** Where to write the list of pinned ids (`about-pins.json`). */
  outFile: string;
  send?: BridgeSend;
}

/** Pins every suggestion, writes their ids to `outFile`, and returns them. */
export function pinAllSuggestions(input: PinAllInput): number[] {
  const ids = aboutSuggestionIds(input.dbPath);
  pinAboutYou(input.automationCwd, ids, input.send);
  writeFileSync(input.outFile, `${JSON.stringify({ pinned: ids }, null, 2)}\n`);
  return ids;
}
