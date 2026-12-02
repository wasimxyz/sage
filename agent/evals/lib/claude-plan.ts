/**
 * Run-wide state of the Claude plan backend, shared by every eval process
 * through the run folder, as the spending ledger is.
 *
 * - The limit marker. When one call reports the plan's usage limit, it writes
 *   `claude-limit.json`, and every later call in the run is "not graded:
 *   Claude usage limit" without starting `claude`. The runner removes the
 *   marker when a session starts, so the steps a `--resume` runs try the plan
 *   again. A resume also runs again each finished step that the limit cut
 *   short (`stepsCutShortByPlanLimit` in `resume.ts`).
 * - The process slots. At most `CLAUDE_MAX_PROCESSES` `claude` processes run
 *   at once across the run. Each uses a few hundred MB, and the grade pool can
 *   ask for about 34 calls at once, which would swap against Ollama while a
 *   setup generates. A slot is a lock file under `claude-slots/`, taken over
 *   when the process that took it is gone.
 * - The line. Calls take slots in the order they asked. Each waiting call has
 *   a ticket under `claude-queue/`, named by the time it asked, and only the
 *   oldest ticket may take a free slot. Without the line, a grader that starts
 *   its next call the moment the last one ends would take every freed slot,
 *   and the simulated user, between Sage's replies, would wait for good.
 */

import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { processIsGone, releaseLock, tryLock } from "./ledger.ts";

export const PLAN_LIMIT_FILE = "claude-limit.json";
export const CLAUDE_SLOTS_DIR = "claude-slots";
export const CLAUDE_QUEUE_DIR = "claude-queue";
/** How many `claude` processes may run at once in one sweep. */
export const CLAUDE_MAX_PROCESSES = 4;
/** Why a call failed at the limit. The simulated user's note gives it with no "not graded: ". */
export const PLAN_LIMIT_REASON = "Claude usage limit";
/** The reason of every call skipped after the limit. */
export const NOT_GRADED_PLAN_LIMIT = `not graded: ${PLAN_LIMIT_REASON}`;
const SLOT_WAIT_MIN_MS = 50;
const SLOT_WAIT_SPREAD_MS = 100;
/** A ticket name: the time, padded so names sort by it, the process, and a random id. */
const TIME_DIGITS = 15;
const ticketPidPattern = /^\d+-(\d+)-/u;

export interface PlanLimit {
  /** When the first call saw the limit, as an ISO time. */
  at: string;
  /** Claude Code's message. */
  message: string;
}

function isFileError(error: unknown, code: string): boolean {
  return (
    error !== null &&
    typeof error === "object" &&
    (error as { code?: unknown }).code === code
  );
}

/** Records that the plan's usage limit was reached. The first record wins. */
export function markPlanLimit(
  runDir: string,
  message: string,
  now = new Date()
): void {
  mkdirSync(runDir, { recursive: true });
  const limit: PlanLimit = { at: now.toISOString(), message };
  try {
    writeFileSync(join(runDir, PLAN_LIMIT_FILE), `${JSON.stringify(limit)}\n`, {
      flag: "wx",
    });
  } catch (error) {
    if (!isFileError(error, "EEXIST")) {
      throw error;
    }
  }
}

/** The recorded limit, or undefined when this run has not reached it. */
export function planLimitReached(runDir: string): PlanLimit | undefined {
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(join(runDir, PLAN_LIMIT_FILE), "utf8")
    );
    if (
      parsed !== null &&
      typeof parsed === "object" &&
      typeof (parsed as PlanLimit).at === "string" &&
      typeof (parsed as PlanLimit).message === "string"
    ) {
      return parsed as PlanLimit;
    }
    return { at: "", message: "" };
  } catch (error) {
    if (isFileError(error, "ENOENT")) {
      return undefined;
    }
    // A marker cut short by a crash still means the limit was reached.
    return { at: "", message: "" };
  }
}

/** Forgets the limit, for a new session of the run. */
export function clearPlanLimit(runDir: string): void {
  rmSync(join(runDir, PLAN_LIMIT_FILE), { force: true });
}

export interface SlotOptions {
  /** How many slots there are. Tests lower it. */
  slots?: number;
}

/**
 * Runs `work` once this call's turn comes and a slot is free, and frees the
 * slot after. It waits as long as it takes: every slot holder is a call with
 * its own timeout.
 */
export async function withClaudeSlot<T>(
  runDir: string,
  work: () => Promise<T>,
  options: SlotOptions = {}
): Promise<T> {
  const slots = options.slots ?? CLAUDE_MAX_PROCESSES;
  const dir = join(runDir, CLAUDE_SLOTS_DIR);
  const queue = join(runDir, CLAUDE_QUEUE_DIR);
  mkdirSync(dir, { recursive: true });
  mkdirSync(queue, { recursive: true });
  const ticket = `${String(Date.now()).padStart(TIME_DIGITS, "0")}-${process.pid}-${randomUUID()}`;
  writeFileSync(join(queue, ticket), "", { flag: "wx" });
  let slot: { path: string; token: string } | undefined;
  try {
    slot = takeSlotInTurn(dir, queue, ticket, slots);
    while (slot === undefined) {
      // biome-ignore lint/performance/noAwaitInLoops: waiting for a free slot is the point.
      await sleep(
        SLOT_WAIT_MIN_MS + Math.floor(Math.random() * SLOT_WAIT_SPREAD_MS)
      );
      slot = takeSlotInTurn(dir, queue, ticket, slots);
    }
  } finally {
    rmSync(join(queue, ticket), { force: true });
  }
  try {
    return await work();
  } finally {
    releaseLock(slot.path, slot.token);
  }
}

/** The tickets still waiting, oldest first. A ticket whose process is gone is removed. */
function waitingTickets(queue: string): string[] {
  const live: string[] = [];
  for (const name of readdirSync(queue).sort()) {
    const pid = Number(ticketPidPattern.exec(name)?.[1]);
    if (
      Number.isSafeInteger(pid) &&
      pid > 0 &&
      pid !== process.pid &&
      processIsGone(pid)
    ) {
      rmSync(join(queue, name), { force: true });
    } else {
      live.push(name);
    }
  }
  return live;
}

/** A slot, when this ticket is the oldest one waiting and a slot is free. */
function takeSlotInTurn(
  dir: string,
  queue: string,
  ticket: string,
  slots: number
): { path: string; token: string } | undefined {
  return waitingTickets(queue)[0] === ticket ? takeSlot(dir, slots) : undefined;
}

/** The first free slot, taken, or undefined when every slot is held. */
function takeSlot(
  dir: string,
  slots: number
): { path: string; token: string } | undefined {
  for (let index = 0; index < slots; index += 1) {
    const path = join(dir, `${index}.lock`);
    const token = tryLock(path);
    if (token !== undefined) {
      return { path, token };
    }
  }
  return undefined;
}
