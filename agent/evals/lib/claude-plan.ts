/**
 * Run-wide state of the Claude plan backend, shared by every eval process
 * through the run folder, as the spending ledger is.
 *
 * - The limit marker. When one call reports the plan's usage limit, it writes
 *   `claude-limit.json`, and every later call in the run is "not graded:
 *   Claude usage limit" without starting `claude`. The runner then starts no
 *   new person. Once the passes under way end, it waits for the limit to reset
 *   (`planRetryAt`), removes the marker, and runs again each finished step
 *   that the limit cut short (`stepsCutShortByPlanLimit` in `resume.ts`). A
 *   new session also removes the marker, and a `--resume` runs those steps
 *   again too.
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

/** Forgets the limit, for a new session of the run or once it resets. */
export function clearPlanLimit(runDir: string): void {
  rmSync(join(runDir, PLAN_LIMIT_FILE), { force: true });
}

/** How long after the reset time the run calls the plan again. */
export const PLAN_RESET_MARGIN_MS = 2 * 60 * 1000;
/** How long the run waits when the message gives no reset time it can read. */
export const PLAN_RETRY_MS = 30 * 60 * 1000;
/** How often a wait checks for Ctrl-C. */
const WAIT_STEP_MS = 1000;
const MONTHS = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];
const HOURS_ON_CLOCK = 12;
const LAST_MINUTE = 59;
const LAST_DAY = 31;
/** "resets 9:20am (America/Los_Angeles)", or with a day: "resets Dec 8, 9am (UTC)". */
const resetPattern =
  /resets\s+(?:at\s+|on\s+)?(?:([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*([ap]m)\b(?:\s*\(([^)]+)\))?/iu;

interface WallTime {
  day: number;
  hour: number;
  minute: number;
  /** 0 for January. */
  month: number;
  year: number;
}

/** The wall clock in a time zone at an instant. Throws on an unknown zone. */
function wallTimeIn(instant: number, timeZone: string): WallTime {
  const parts = new Intl.DateTimeFormat("en-US", {
    day: "numeric",
    hour: "numeric",
    hourCycle: "h23",
    minute: "numeric",
    month: "numeric",
    timeZone,
    year: "numeric",
  }).formatToParts(new Date(instant));
  const field = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value);
  return {
    day: field("day"),
    hour: field("hour"),
    minute: field("minute"),
    month: field("month") - 1,
    year: field("year"),
  };
}

/** The instant a wall time names in a time zone. */
function instantOf(wall: WallTime, timeZone: string): number {
  const asUtc = Date.UTC(
    wall.year,
    wall.month,
    wall.day,
    wall.hour,
    wall.minute
  );
  const offsetAt = (instant: number): number => {
    const seen = wallTimeIn(instant, timeZone);
    return (
      Date.UTC(seen.year, seen.month, seen.day, seen.hour, seen.minute) -
      Math.floor(instant / 60_000) * 60_000
    );
  };
  const guess = asUtc - offsetAt(asUtc);
  return asUtc - offsetAt(guess);
}

/**
 * When the plan's usage limit resets, read from Claude Code's message, such as
 * "You've hit your session limit · resets 9:20am (America/Los_Angeles)". A time
 * with no day is the first such time after the limit was reached. A message
 * with no time zone is read in this Mac's. Undefined when the message gives no
 * time this can read.
 */
export function planLimitResetAt(
  limit: PlanLimit,
  now = new Date(),
  localZone = Intl.DateTimeFormat().resolvedOptions().timeZone
): Date | undefined {
  const match = resetPattern.exec(limit.message);
  if (match === null) {
    return;
  }
  const [, monthName, dayText, hourText, minuteText, half, zoneText] = match;
  const hour = Number(hourText);
  const minute = Number(minuteText ?? "0");
  if (hour < 1 || hour > HOURS_ON_CLOCK || minute > LAST_MINUTE) {
    return;
  }
  const hour24 =
    (hour % HOURS_ON_CLOCK) +
    (half?.toLowerCase() === "pm" ? HOURS_ON_CLOCK : 0);
  let date: { day: number; month: number } | undefined;
  if (monthName !== undefined) {
    const month = MONTHS.indexOf(monthName.toLowerCase());
    const day = Number(dayText);
    if (month === -1 || day < 1 || day > LAST_DAY) {
      return;
    }
    date = { day, month };
  }
  const reached = Date.parse(limit.at);
  const base = Number.isNaN(reached) ? now.getTime() : reached;
  // A zone Intl doesn't know falls back to this Mac's.
  const zones =
    zoneText === undefined ? [localZone] : [zoneText.trim(), localZone];
  for (const timeZone of zones) {
    try {
      return new Date(
        nextResetAfter(base, { ...date, hour: hour24, minute }, timeZone)
      );
    } catch {
      // An unknown time zone. Try the next.
    }
  }
}

/**
 * The first instant after `base` with this time, and this day when there is
 * one. Throws on an unknown time zone.
 */
function nextResetAfter(
  base: number,
  time: { day?: number; hour: number; minute: number; month?: number },
  timeZone: string
): number {
  const today = wallTimeIn(base, timeZone);
  if (time.month === undefined || time.day === undefined) {
    const wall = { ...today, hour: time.hour, minute: time.minute };
    const sameDay = instantOf(wall, timeZone);
    return sameDay > base
      ? sameDay
      : instantOf({ ...wall, day: wall.day + 1 }, timeZone);
  }
  const wall: WallTime = {
    day: time.day,
    hour: time.hour,
    minute: time.minute,
    month: time.month,
    year: today.year,
  };
  const thisYear = instantOf(wall, timeZone);
  return thisYear > base
    ? thisYear
    : instantOf({ ...wall, year: wall.year + 1 }, timeZone);
}

/**
 * When the run calls the plan again: a little after the limit resets, or
 * `PLAN_RETRY_MS` from now when the message gives no reset time. Never before
 * now.
 */
export function planRetryAt(
  limit: PlanLimit,
  now = new Date(),
  localZone?: string
): Date {
  const reset = planLimitResetAt(limit, now, localZone);
  if (reset === undefined) {
    return new Date(now.getTime() + PLAN_RETRY_MS);
  }
  return new Date(
    Math.max(reset.getTime() + PLAN_RESET_MARGIN_MS, now.getTime())
  );
}

export interface PlanWaitOptions {
  abort: { aborted: boolean };
  /** Tests replace the clock and the sleep. */
  now?: () => number;
  sleep?: (ms: number) => Promise<unknown>;
}

/**
 * Waits until `until`, or until the run is stopped. It sleeps a second at a
 * time, so Ctrl-C ends the wait at once. Returns how long it waited.
 */
export async function waitUntil(
  until: Date,
  options: PlanWaitOptions
): Promise<number> {
  const now = options.now ?? Date.now;
  const pause = options.sleep ?? sleep;
  const started = now();
  while (!options.abort.aborted && now() < until.getTime()) {
    // biome-ignore lint/performance/noAwaitInLoops: waiting is the point.
    await pause(Math.min(WAIT_STEP_MS, until.getTime() - now()));
  }
  return now() - started;
}

export interface SlotOptions {
  /**
   * Goes ahead of every call without it. The cloud stand-in's calls use it:
   * Sage's Dream and Chat wait on them with time limits of their own, and the
   * grade pool can queue dozens of judge calls.
   */
  priority?: boolean;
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
  // A priority ticket is named for time 0, so it sorts before every other.
  const asked = options.priority === true ? 0 : Date.now();
  const ticket = `${String(asked).padStart(TIME_DIGITS, "0")}-${process.pid}-${randomUUID()}`;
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
