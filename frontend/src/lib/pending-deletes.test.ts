import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";

import {
  type CommitResult,
  commit,
  commitAll,
  discardAll,
  hiddenIds,
  hide,
  isHidden,
  onCommitted,
  openJournal,
  restore,
  subscribe,
  undo,
} from "./pending-deletes.ts";

const storageKey = "sage-pending-deletes:v2";
const oldStorageKey = "sage-pending-deletes:v1";
const journal = "journal-a";
const otherJournal = "journal-b";

// Node has no localStorage. This stands in for it, and a test can read it.
const fakeStorage = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (key: string) => fakeStorage.get(key) ?? null,
    removeItem: (key: string) => {
      fakeStorage.delete(key);
    },
    setItem: (key: string, value: string) => {
      fakeStorage.set(key, value);
    },
  },
});

// Pretend the last launch left these deletes waiting. Forgetting what earlier
// tests did makes the module read the store afresh.
function seedStorage(items: unknown) {
  discardAll();
  fakeStorage.set(
    storageKey,
    typeof items === "string" ? items : JSON.stringify(items)
  );
}

function stored(): unknown {
  const raw = fakeStorage.get(storageKey);
  return raw === undefined ? null : JSON.parse(raw);
}

// Open a journal the way a launch does: nothing is in memory, and the page
// learns which journal is open before any provider restores.
function relaunch(id: string) {
  const saved = fakeStorage.get(storageKey);
  discardAll();
  fakeStorage.clear();
  if (saved !== undefined) {
    fakeStorage.set(storageKey, saved);
  }
  openJournal(id);
}

// Restore and run one kind, the way a provider does as it mounts.
async function restoreAndRun(kind: "chat" | "entry"): Promise<number[]> {
  const ran: number[] = [];
  restore(kind, (id) => {
    ran.push(id);
    return Promise.resolve("done");
  });
  await commitAll(kind);
  return ran;
}

beforeEach(() => {
  openJournal(journal);
});

afterEach(() => {
  discardAll();
  fakeStorage.clear();
});

function runner(...results: CommitResult[]) {
  const calls = { count: 0 };
  const run = (): Promise<CommitResult> => {
    calls.count += 1;
    const result = results[Math.min(calls.count - 1, results.length - 1)];
    return Promise.resolve(result ?? "done");
  };
  return { calls, run };
}

test("hiding a row puts its id in the hidden set for its kind only", () => {
  hide("entry", 4, runner("done").run);
  assert.equal(isHidden("entry", 4), true);
  assert.equal(isHidden("chat", 4), false);
  assert.deepEqual([...hiddenIds("entry")], [4]);
});

test("undo shows the row again and the delete never runs", async () => {
  const { calls, run } = runner("done");
  const key = hide("entry", 4, run);
  assert.equal(undo(key), true);
  assert.equal(isHidden("entry", 4), false);
  await commit(key);
  assert.equal(calls.count, 0);
});

test("a finished delete tells listeners before the row leaves the hidden set", async () => {
  const seen: string[] = [];
  const stop = onCommitted((kind, id) => {
    seen.push(`${kind}:${id}:hiddenWhenTold=${isHidden(kind, id)}`);
  });
  const key = hide("chat", 9, runner("done").run);
  await commit(key);
  stop();
  assert.deepEqual(seen, ["chat:9:hiddenWhenTold=true"]);
  assert.equal(isHidden("chat", 9), false);
});

test("a failed delete brings the row back and tells no one it is gone", async () => {
  const seen: number[] = [];
  const stop = onCommitted((_kind, id) => {
    seen.push(id);
  });
  const key = hide("entry", 2, runner("failed").run);
  await commit(key);
  stop();
  assert.deepEqual(seen, []);
  assert.equal(isHidden("entry", 2), false);
});

test("a commit that throws counts as failed", async () => {
  const key = hide("entry", 2, () => Promise.reject(new Error("boom")));
  await commit(key);
  assert.equal(isHidden("entry", 2), false);
});

test("a retry keeps the row hidden until a later attempt succeeds", async () => {
  const { calls, run } = runner("retry", "done");
  const key = hide("entry", 7, run);
  await commit(key);
  assert.equal(isHidden("entry", 7), true);
  await commitAll();
  assert.equal(calls.count, 2);
  assert.equal(isHidden("entry", 7), false);
});

test("a delete that is running cannot be undone or run twice", async () => {
  let release: (result: CommitResult) => void = () => undefined;
  const calls = { count: 0 };
  const key = hide("entry", 3, () => {
    calls.count += 1;
    return new Promise<CommitResult>((resolve) => {
      release = resolve;
    });
  });
  const first = commit(key);
  assert.equal(undo(key), false);
  await commit(key);
  assert.equal(calls.count, 1);
  release("done");
  await first;
  assert.equal(isHidden("entry", 3), false);
});

test("commitAll can limit itself to one kind", async () => {
  const entry = runner("done");
  const chat = runner("done");
  hide("entry", 1, entry.run);
  hide("chat", 1, chat.run);
  await commitAll("entry");
  assert.equal(entry.calls.count, 1);
  assert.equal(chat.calls.count, 0);
  assert.equal(isHidden("chat", 1), true);
});

test("two deletes of the same row hide it until both are settled", () => {
  const a = hide("entry", 5, runner("done").run);
  const b = hide("entry", 5, runner("done").run);
  undo(a);
  assert.equal(isHidden("entry", 5), true);
  undo(b);
  assert.equal(isHidden("entry", 5), false);
});

test("discardAll forgets deletes without running them", async () => {
  const { calls, run } = runner("done");
  hide("entry", 1, run);
  discardAll();
  await commitAll();
  assert.equal(calls.count, 0);
  assert.equal(isHidden("entry", 1), false);
});

test("a kind that did not change keeps the same set, so subscribers skip a render", () => {
  hide("entry", 1, runner("done").run);
  const before = hiddenIds("chat");
  hide("entry", 2, runner("done").run);
  assert.equal(hiddenIds("chat"), before);
  const entries = hiddenIds("entry");
  assert.equal(hiddenIds("entry"), entries);
});

test("subscribers are told on every change and can stop listening", () => {
  let told = 0;
  const stop = subscribe(() => {
    told += 1;
  });
  const key = hide("entry", 1, runner("done").run);
  undo(key);
  stop();
  hide("entry", 2, runner("done").run);
  assert.equal(told, 2);
});

test("waiting deletes are saved, and undo or a finished delete clears them", async () => {
  const keep = hide("entry", 1, runner("done").run);
  hide("chat", 2, runner("done").run);
  assert.deepEqual(stored(), [
    { id: 1, journal, kind: "entry" },
    { id: 2, journal, kind: "chat" },
  ]);
  undo(keep);
  assert.deepEqual(stored(), [{ id: 2, journal, kind: "chat" }]);
  await commitAll();
  assert.equal(stored(), null);
});

test("a delete that must retry stays saved", async () => {
  hide("entry", 7, runner("retry").run);
  await commitAll();
  assert.deepEqual(stored(), [{ id: 7, journal, kind: "entry" }]);
});

test("restore hides rows saved by an earlier launch and runs their delete", async () => {
  seedStorage([{ id: 5, journal, kind: "entry" }]);
  const ran: number[] = [];
  restore("entry", (id) => {
    ran.push(id);
    return Promise.resolve("done");
  });
  assert.equal(isHidden("entry", 5), true);
  await commitAll("entry");
  assert.deepEqual(ran, [5]);
  assert.equal(isHidden("entry", 5), false);
  assert.equal(stored(), null);
});

test("restoring one kind keeps the other kind's saved deletes", () => {
  seedStorage([
    { id: 5, journal, kind: "entry" },
    { id: 8, journal, kind: "chat" },
  ]);
  restore("entry", () => Promise.resolve("done"));
  assert.deepEqual(stored(), [
    { id: 8, journal, kind: "chat" },
    { id: 5, journal, kind: "entry" },
  ]);
  restore("chat", () => Promise.resolve("done"));
  assert.equal(isHidden("chat", 8), true);
});

test("restore ignores a row that is already waiting and unreadable storage", () => {
  const key = hide("entry", 5, runner("done").run);
  restore("entry", () => Promise.resolve("done"));
  assert.equal(undo(key), true);
  assert.equal(isHidden("entry", 5), false);
  seedStorage("not json");
  restore("entry", () => Promise.resolve("done"));
  assert.equal(isHidden("entry", 5), false);
});

test("discardAll also forgets saved deletes", () => {
  hide("entry", 1, runner("done").run);
  discardAll();
  assert.equal(stored(), null);
});

test("a delete left waiting in one journal never runs in another", async () => {
  hide("chat", 1, runner("retry").run);
  hide("entry", 1, runner("retry").run);
  relaunch(otherJournal);
  assert.deepEqual(await restoreAndRun("chat"), []);
  assert.deepEqual(await restoreAndRun("entry"), []);
  assert.equal(isHidden("chat", 1), false);
  assert.equal(isHidden("entry", 1), false);
});

test("a delete still runs in its own journal after another was opened", async () => {
  hide("chat", 1, runner("retry").run);
  relaunch(otherJournal);
  await restoreAndRun("chat");
  // The other journal saves and finishes a delete of its own meanwhile.
  hide("chat", 1, runner("done").run);
  await commitAll();
  relaunch(journal);
  assert.deepEqual(await restoreAndRun("chat"), [1]);
  assert.equal(stored(), null);
});

test("a data wipe forgets only the open journal's deletes", () => {
  seedStorage([
    { id: 1, journal, kind: "entry" },
    { id: 1, journal: otherJournal, kind: "entry" },
  ]);
  discardAll();
  assert.deepEqual(stored(), [{ id: 1, journal: otherJournal, kind: "entry" }]);
});

test("a saved delete that names no journal is forgotten", async () => {
  fakeStorage.set(oldStorageKey, JSON.stringify([{ id: 1, kind: "chat" }]));
  seedStorage([
    { id: 2, kind: "chat" },
    { id: 3, journal: "", kind: "chat" },
  ]);
  openJournal(journal);
  assert.deepEqual(await restoreAndRun("chat"), []);
  assert.equal(fakeStorage.has(oldStorageKey), false);
  assert.equal(stored(), null);
});

test("with no journal id, a delete works but is not saved or restored", async () => {
  seedStorage([{ id: 5, journal, kind: "chat" }]);
  openJournal("");
  assert.deepEqual(await restoreAndRun("chat"), []);
  const { calls, run } = runner("done");
  const key = hide("chat", 6, run);
  assert.equal(isHidden("chat", 6), true);
  assert.deepEqual(stored(), [{ id: 5, journal, kind: "chat" }]);
  await commit(key);
  assert.equal(calls.count, 1);
});
