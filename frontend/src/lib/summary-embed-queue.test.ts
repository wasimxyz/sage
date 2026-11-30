import assert from "node:assert/strict";
import test from "node:test";

import { createSummaryEmbedQueue } from "./summary-embed-queue.ts";

const ready = Promise.resolve();

/** Sage's answer to a summary that was embedded again. */
const updated = { updated: true };

test("summaries are embedded one at a time, after the entries", async () => {
  const log: string[] = [];
  let release: () => void = () => undefined;
  const entriesDone = new Promise<void>((resolve) => {
    release = resolve;
  });
  const queue = createSummaryEmbedQueue({
    embed: (id) => {
      log.push(`embed ${id}`);
      return Promise.resolve(updated);
    },
    onOllamaDown: () => undefined,
  });

  const run = queue.add([3, 1, 2], entriesDone);
  await ready;
  assert.deepEqual(log, []);
  release();
  await run;
  assert.deepEqual(log, ["embed 3", "embed 1", "embed 2"]);
});

test("a summary that is already waiting is not queued twice", async () => {
  const log: number[] = [];
  let release: () => void = () => undefined;
  const entriesDone = new Promise<void>((resolve) => {
    release = resolve;
  });
  const queue = createSummaryEmbedQueue({
    embed: (id) => {
      log.push(id);
      return Promise.resolve(updated);
    },
    onOllamaDown: () => undefined,
  });
  queue.add([1, 2], entriesDone);
  const second = queue.add([2, 3], entriesDone);
  release();
  await second;
  assert.deepEqual(log, [1, 2, 3]);
});

test("Ollama stopping a run asks for another pass and leaves the rest", async () => {
  const log: number[] = [];
  let down = 0;
  const queue = createSummaryEmbedQueue({
    embed: (id) => {
      log.push(id);
      if (id === 2) {
        return Promise.reject(
          new Error("handler_failed: Local AI is not running.")
        );
      }
      return Promise.resolve(updated);
    },
    onOllamaDown: () => {
      down += 1;
    },
  });
  await queue.add([1, 2, 3], ready);
  assert.deepEqual(log, [1, 2]);
  assert.equal(down, 1);
  // The next pass picks up the ones that were left.
  await queue.add([2, 3], ready);
  assert.deepEqual(log, [1, 2, 2]);
});

test("a summary that fails for another reason is skipped", async () => {
  const log: number[] = [];
  let down = 0;
  const queue = createSummaryEmbedQueue({
    embed: (id) => {
      log.push(id);
      if (id === 1) {
        return Promise.reject(new Error("handler_failed: Summary not found."));
      }
      return Promise.resolve({ updated: false });
    },
    onOllamaDown: () => {
      down += 1;
    },
  });
  await queue.add([1, 2], ready);
  assert.deepEqual(log, [1, 2]);
  assert.equal(down, 0);
});

test("a delete that ran during a call tries the summary again", async () => {
  const log: number[] = [];
  const queue = createSummaryEmbedQueue({
    embed: (id) => {
      log.push(id);
      if (log.length === 1) {
        return Promise.reject(
          new Error("handler_failed: Journal data was deleted.")
        );
      }
      return Promise.resolve(updated);
    },
    onOllamaDown: () => undefined,
  });
  await queue.add([5], ready);
  assert.deepEqual(log, [5, 5]);
});
