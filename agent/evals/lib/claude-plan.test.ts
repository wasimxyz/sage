import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import {
  CLAUDE_QUEUE_DIR,
  CLAUDE_SLOTS_DIR,
  clearPlanLimit,
  markPlanLimit,
  PLAN_RESET_MARGIN_MS,
  PLAN_RETRY_MS,
  planLimitReached,
  planLimitResetAt,
  planRetryAt,
  waitUntil,
  withClaudeSlot,
} from "./claude-plan.ts";

function runDir(): string {
  return join(mkdtempSync(join(tmpdir(), "sage-claude-plan-")), "run");
}

/** The id of a process that has already ended. */
function deadPid(): number {
  const { pid } = spawnSync(process.execPath, ["-e", ""]);
  assert.ok(typeof pid === "number" && pid > 0);
  return pid;
}

test("the first limit a run reaches is kept until a new session clears it", () => {
  const dir = runDir();
  assert.equal(planLimitReached(dir), undefined);
  markPlanLimit(dir, "first", new Date("2026-11-28T03:00:00Z"));
  markPlanLimit(dir, "second");
  assert.deepEqual(planLimitReached(dir), {
    at: "2026-11-28T03:00:00.000Z",
    message: "first",
  });
  clearPlanLimit(dir);
  assert.equal(planLimitReached(dir), undefined);
  clearPlanLimit(dir);
});

test("a limit marker cut short still counts as the limit", () => {
  const dir = runDir();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "claude-limit.json"), '{"at":');
  assert.notEqual(planLimitReached(dir), undefined);
});

test("no more than the slots run at once, and each frees its slot", async () => {
  const dir = runDir();
  let running = 0;
  let most = 0;
  const work = async (value: number) => {
    running += 1;
    most = Math.max(most, running);
    await new Promise((resolve) => setTimeout(resolve, 20));
    running -= 1;
    return value;
  };
  const results = await Promise.all(
    [1, 2, 3, 4, 5, 6].map((value) =>
      withClaudeSlot(dir, () => work(value), { slots: 2 })
    )
  );
  assert.deepEqual(results, [1, 2, 3, 4, 5, 6]);
  assert.equal(most, 2);
});

test("a slot frees itself when its work throws", async () => {
  const dir = runDir();
  await assert.rejects(
    withClaudeSlot(dir, () => Promise.reject(new Error("boom")), { slots: 1 })
  );
  assert.equal(
    await withClaudeSlot(dir, () => Promise.resolve(7), { slots: 1 }),
    7
  );
});

test("a slot left by a process that ended is taken over", async () => {
  const dir = runDir();
  const slots = join(dir, CLAUDE_SLOTS_DIR);
  mkdirSync(slots, { recursive: true });
  writeFileSync(join(slots, "0.lock"), `${deadPid()} gone 2026-11-28\n`);
  assert.equal(
    await withClaudeSlot(dir, () => Promise.resolve("ran"), { slots: 1 }),
    "ran"
  );
});

test("a call that asks between busy graders still gets its turn", async () => {
  // Eight graders start a new call 2 ms after each one ends. Without the line,
  // they took every freed slot and the simulated user never got one.
  const dir = runDir();
  const done = new AbortController();
  const grader = async () => {
    while (!done.signal.aborted) {
      // biome-ignore lint/performance/noAwaitInLoops: each grader calls one after another.
      await withClaudeSlot(dir, () => sleep(60));
      await sleep(2);
    }
  };
  const graders = Array.from({ length: 8 }, grader);
  await sleep(20);
  const waits: number[] = [];
  for (let turn = 0; turn < 5; turn += 1) {
    const asked = Date.now();
    // biome-ignore lint/performance/noAwaitInLoops: a conversation's turns come one after another.
    await withClaudeSlot(dir, async () => {
      waits.push(Date.now() - asked);
      await sleep(10);
    });
    await sleep(20);
  }
  done.abort();
  await Promise.all(graders);
  assert.equal(waits.length, 5);
  assert.ok(Math.max(...waits) < 2000, `waits: ${waits.join(", ")}`);
});

test("a priority call goes ahead of the calls that asked before it", async () => {
  const dir = runDir();
  const order: string[] = [];
  let release = (): void => undefined;
  const held = withClaudeSlot(
    dir,
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    { slots: 1 }
  );
  await sleep(20);
  const waiting = withClaudeSlot(
    dir,
    () => {
      order.push("judge");
      return Promise.resolve();
    },
    { slots: 1 }
  );
  await sleep(20);
  const priority = withClaudeSlot(
    dir,
    () => {
      order.push("stand-in");
      return Promise.resolve();
    },
    { priority: true, slots: 1 }
  );
  await sleep(20);
  release();
  await Promise.all([held, waiting, priority]);
  assert.deepEqual(order, ["stand-in", "judge"]);
});

test("a ticket left by a process that ended does not hold up the line", async () => {
  const dir = runDir();
  const queue = join(dir, CLAUDE_QUEUE_DIR);
  mkdirSync(queue, { recursive: true });
  writeFileSync(join(queue, `000000000000001-${deadPid()}-gone`), "");
  assert.equal(
    await withClaudeSlot(dir, () => Promise.resolve("ran"), { slots: 1 }),
    "ran"
  );
});

test("the reset time is read from Claude Code's message, in the zone it names", () => {
  const limit = {
    at: "2026-12-02T15:51:24.274Z",
    message:
      "Claude Code: You've hit your session limit · resets 9:20am (America/Los_Angeles)",
  };
  assert.equal(
    planLimitResetAt(limit)?.toISOString(),
    "2026-12-02T17:20:00.000Z"
  );
  assert.equal(
    planRetryAt(limit, new Date(limit.at)).toISOString(),
    "2026-12-02T17:22:00.000Z"
  );
});

test("a reset time already past that day is the next day's", () => {
  const limit = {
    at: "2026-12-02T23:30:00.000Z",
    message: "You've hit your session limit · resets 3pm (America/Los_Angeles)",
  };
  // 3:30 PM in Los Angeles, so 3 PM comes again tomorrow.
  assert.equal(
    planLimitResetAt(limit)?.toISOString(),
    "2026-12-03T23:00:00.000Z"
  );
  const midnight = {
    at: "2026-12-02T10:00:00.000Z",
    message: "You've hit your session limit · resets 12am (UTC)",
  };
  assert.equal(
    planLimitResetAt(midnight)?.toISOString(),
    "2026-12-03T00:00:00.000Z"
  );
});

test("a reset with a day is that day, in the next year once it has passed", () => {
  const weekly = {
    at: "2026-12-02T15:00:00.000Z",
    message:
      "You've hit your weekly limit · resets Dec 8, 9am (America/New_York)",
  };
  assert.equal(
    planLimitResetAt(weekly)?.toISOString(),
    "2026-12-08T14:00:00.000Z"
  );
  const january = {
    at: "2026-12-30T15:00:00.000Z",
    message: "You've hit your weekly limit · resets Jan 2 at 9:30pm (UTC)",
  };
  assert.equal(
    planLimitResetAt(january)?.toISOString(),
    "2027-01-02T21:30:00.000Z"
  );
});

test("a message with no zone, or one Intl doesn't know, is read in this Mac's zone", () => {
  const limit = {
    at: "2026-07-01T12:00:00.000Z",
    message: "You've hit your session limit · resets 5pm",
  };
  assert.equal(
    planLimitResetAt(limit, undefined, "Europe/Berlin")?.toISOString(),
    "2026-07-01T15:00:00.000Z"
  );
  assert.equal(
    planLimitResetAt(
      { ...limit, message: `${limit.message} (Mars/Olympus)` },
      undefined,
      "Europe/Berlin"
    )?.toISOString(),
    "2026-07-01T15:00:00.000Z"
  );
});

test("with no reset time to read, the run tries again in half an hour", () => {
  const now = new Date("2026-12-02T15:51:24.000Z");
  for (const message of [
    "Claude usage limit",
    "You've hit your session limit · resets 13pm (UTC)",
    "You've hit your session limit · resets Foo 3, 9am (UTC)",
  ]) {
    const limit = { at: now.toISOString(), message };
    assert.equal(planLimitResetAt(limit), undefined, message);
    assert.equal(
      planRetryAt(limit, now).getTime(),
      now.getTime() + PLAN_RETRY_MS,
      message
    );
  }
  // A marker cut short by a crash has no time either, so the wait counts from now.
  assert.equal(
    planRetryAt({ at: "", message: "" }, now).getTime(),
    now.getTime() + PLAN_RETRY_MS
  );
});

test("a reset already past by the time the run looks means no wait", () => {
  const limit = {
    at: "2026-12-02T15:51:24.274Z",
    message:
      "You've hit your session limit · resets 9:20am (America/Los_Angeles)",
  };
  const later = new Date("2026-12-02T18:00:00.000Z");
  assert.equal(planRetryAt(limit, later).getTime(), later.getTime());
  assert.equal(
    planRetryAt(limit, new Date("2026-12-02T17:00:00.000Z")).getTime(),
    Date.parse("2026-12-02T17:20:00.000Z") + PLAN_RESET_MARGIN_MS
  );
});

test("a wait sleeps until its time, and Ctrl-C ends it at once", async () => {
  let clock = 0;
  const pauses: number[] = [];
  const fake = {
    now: () => clock,
    sleep: (ms: number) => {
      pauses.push(ms);
      clock += ms;
      return Promise.resolve();
    },
  };
  const abort = { aborted: false };
  assert.equal(await waitUntil(new Date(2500), { abort, ...fake }), 2500);
  assert.deepEqual(pauses, [1000, 1000, 500]);

  clock = 0;
  pauses.length = 0;
  const stopped = await waitUntil(new Date(10_000), {
    abort,
    now: fake.now,
    sleep: (ms: number) => {
      clock += ms;
      abort.aborted = clock >= 3000;
      return Promise.resolve();
    },
  });
  assert.equal(stopped, 3000);
  assert.equal(await waitUntil(new Date(60_000), { abort, ...fake }), 0);
});
