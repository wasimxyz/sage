import assert from "node:assert/strict";
import test from "node:test";

import { registerBeforeLock, saveBeforeLock } from "./before-lock.ts";

test("waits for every registered save", async () => {
  const done: string[] = [];
  const removeSlow = registerBeforeLock(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    done.push("slow");
  });
  const removeFast = registerBeforeLock(() => {
    done.push("fast");
    return Promise.resolve();
  });
  await saveBeforeLock();
  assert.deepEqual(done, ["fast", "slow"]);
  removeSlow();
  removeFast();
});

test("a save that fails or throws does not stop the others", async () => {
  const done: string[] = [];
  const removeRejects = registerBeforeLock(() =>
    Promise.reject(new Error("Could not save this entry."))
  );
  const removeThrows = registerBeforeLock(() => {
    throw new Error("The editor is gone.");
  });
  const removeSaves = registerBeforeLock(() => {
    done.push("saved");
    return Promise.resolve();
  });
  await saveBeforeLock();
  assert.deepEqual(done, ["saved"]);
  removeRejects();
  removeThrows();
  removeSaves();
});

test("a removed save no longer runs, and none is fine", async () => {
  let runs = 0;
  const remove = registerBeforeLock(() => {
    runs += 1;
    return Promise.resolve();
  });
  await saveBeforeLock();
  remove();
  await saveBeforeLock();
  assert.equal(runs, 1);
});
