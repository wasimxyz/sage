import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { leaveOnceSaved, type OpenEntry } from "./leave-entry.ts";

/**
 * The open entry as the journal keeps it: a flag for text that is not saved,
 * which a refused save sets again, and one save at a time.
 */
function openEntry({
  accepts = () => true,
  blankNew = false,
  canSave = true,
}: {
  accepts?: (text: string) => boolean;
  blankNew?: boolean;
  canSave?: boolean;
} = {}) {
  const entry = {
    dirty: true,
    /** Runs while a save is on its way, as a key pressed then does. */
    duringSave: (): void => undefined,
    refused: false,
    saves: [] as string[],
    text: "a",
    type(more: string) {
      entry.text += more;
      entry.dirty = true;
    },
  };
  let newest = 0;
  let chain = Promise.resolve();
  const saveNow = async () => {
    if (!(canSave && entry.dirty)) {
      return;
    }
    entry.dirty = false;
    const { text } = entry;
    entry.saves.push(text);
    entry.duringSave();
    await new Promise((resolve) => setTimeout(resolve, 1));
    entry.refused = !accepts(text);
    entry.dirty ||= entry.refused;
  };
  const leave = (go: () => Promise<void> | void) => {
    newest += 1;
    const count = newest;
    const state: OpenEntry = {
      canSave: () => canSave,
      isBlankNew: () => blankNew,
      isNewest: () => count === newest,
      save: async () => {
        chain = chain.then(saveNow);
        await chain;
        return !entry.dirty;
      },
      wasRefused: () => entry.refused,
    };
    return leaveOnceSaved(state, go);
  };
  return { entry, leave };
}

/** Counts the times Sage went on to the other screen. */
function counter() {
  const steps = { went: 0 };
  return {
    go: () => {
      steps.went += 1;
    },
    steps,
  };
}

test("a saved entry is left", async () => {
  const { entry, leave } = openEntry();
  const { go, steps } = counter();
  assert.equal(await leave(go), "went");
  assert.equal(steps.went, 1);
  assert.deepEqual(entry.saves, ["a"]);
});

test("a refused save keeps Sage on the entry", async () => {
  const { entry, leave } = openEntry({ accepts: () => false });
  const { go, steps } = counter();
  assert.equal(await leave(go), "kept");
  assert.equal(steps.went, 0);
  assert.deepEqual(entry.saves, ["a"]);
});

test("a key typed during a save that works is saved too, and Sage goes", async () => {
  const { entry, leave } = openEntry();
  const { go, steps } = counter();
  entry.duringSave = () => {
    entry.duringSave = () => undefined;
    entry.type("b");
  };
  assert.equal(await leave(go), "went");
  assert.equal(steps.went, 1);
  assert.deepEqual(entry.saves, ["a", "ab"]);
});

test("a key typed during a save that takes the entry over the limit keeps it open", async () => {
  const { entry, leave } = openEntry({ accepts: (text) => text.length < 2 });
  const { go, steps } = counter();
  entry.duringSave = () => {
    entry.duringSave = () => undefined;
    entry.type("b");
  };
  assert.equal(await leave(go), "kept");
  assert.equal(steps.went, 0);
  assert.deepEqual(entry.saves, ["a", "ab"]);
});

test("a blank new entry is left even when its save is refused", async () => {
  const { leave } = openEntry({ accepts: () => false, blankNew: true });
  const { go, steps } = counter();
  assert.equal(await leave(go), "went");
  assert.equal(steps.went, 1);
});

test("with nothing on screen to save, Sage goes", async () => {
  const { entry, leave } = openEntry({ canSave: false });
  const { go, steps } = counter();
  assert.equal(await leave(go), "went");
  assert.equal(steps.went, 1);
  assert.deepEqual(entry.saves, []);
});

test("of two ways out at once, only the newer one goes", async () => {
  const { leave } = openEntry();
  const older = counter();
  const newer = counter();
  const results = await Promise.all([leave(older.go), leave(newer.go)]);
  assert.deepEqual(results, ["replaced", "went"]);
  assert.equal(older.steps.went, 0);
  assert.equal(newer.steps.went, 1);
});

test("two ways out of a blank new entry never say it stayed", async () => {
  const { leave } = openEntry({ accepts: () => false, blankNew: true });
  const { go, steps } = counter();
  const results = await Promise.all([leave(go), leave(go)]);
  assert.deepEqual(results, ["replaced", "went"]);
  assert.equal(steps.went, 1);
});

test("of two ways out at once, a refused save stops both", async () => {
  const { leave } = openEntry({ accepts: () => false });
  const { go, steps } = counter();
  const results = await Promise.all([leave(go), leave(go)]);
  assert.deepEqual(results, ["replaced", "kept"]);
  assert.equal(steps.went, 0);
});

// Node can't render the journal, so these read its source.
const journalProvider = readFileSync(
  new URL("../components/journal-provider.tsx", import.meta.url),
  "utf8"
);

// One `useCallback` in the provider, up to the next statement at its depth.
const nextStatement = /\n {2}(?:const |\/\/ |useEffect\()/u;
const answersWithLeaveFor = /(?:return|=>)\s+await leaveFor\($/u;
const showsAScreen = /setSection\(/u;
const replacesTheEditor =
  /setSelection\(|setSection\("(?:chat|memories)"\)|await flush\(\)/u;
const waitsForFlush = /await flush\(\)/u;
const dropsFlushAnswer = /^\s*await flush\(\);$/gmu;

function callbackBody(name: string): string {
  const start = journalProvider.indexOf(`  const ${name} = useCallback(`);
  assert.ok(start > 0, `${name} is missing`);
  const rest = journalProvider.slice(start + 1);
  const end = rest.search(nextStatement);
  assert.ok(end > 0, `${name} has no end`);
  return rest.slice(0, end);
}

/** Splits a callback at its `leaveFor(…)` call, up to the matching bracket. */
function splitAtLeaveFor(name: string) {
  const body = callbackBody(name);
  const call = "leaveFor(";
  const start = body.indexOf(call) + call.length;
  assert.ok(start >= call.length, `${name} does not go through leaveFor`);
  let end = start;
  for (let depth = 1; depth > 0; end += 1) {
    assert.ok(end < body.length, `${name} has no end to its leaveFor call`);
    if (body[end] === "(") {
      depth += 1;
    } else if (body[end] === ")") {
      depth -= 1;
    }
  }
  return {
    after: body.slice(end),
    before: body.slice(0, start),
    steps: body.slice(start, end),
  };
}

test("every way out of the open entry waits for leaveOnceSaved", () => {
  for (const name of ["select", "startDraft", "showChat", "showMemories"]) {
    const { after, before, steps } = splitAtLeaveFor(name);
    assert.match(before, answersWithLeaveFor, `${name} drops the answer`);
    assert.match(steps, showsAScreen, `${name} hands over no steps`);
    for (const outside of [before, after]) {
      assert.doesNotMatch(
        outside,
        replacesTheEditor,
        `${name} replaces the editor without waiting for the save`
      );
    }
  }
});

test("a flush whose answer is dropped never replaces the editor's text", () => {
  // Settings opens over the entry, and an import adds entries beside it.
  // Neither puts other text in the editor, so these two may go on after a
  // failed save. A third use needs the same reason, or `leaveFor`.
  const dropped = journalProvider.match(dropsFlushAnswer) ?? [];
  assert.equal(dropped.length, 2);
  assert.match(callbackBody("showSettings"), waitsForFlush);
  assert.match(callbackBody("importEntries"), waitsForFlush);
});
