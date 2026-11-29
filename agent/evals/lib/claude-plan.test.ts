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
  planLimitReached,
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
