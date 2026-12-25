import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  couldNotSaveEntry,
  entryTooLong,
  saveFailureMessage,
} from "./save-errors.ts";

test("an entry over the limit says it is too long", () => {
  assert.equal(
    saveFailureMessage(new Error("handler_failed: TooLarge")),
    entryTooLong
  );
  // Matched whole, in its own case.
  assert.equal(
    saveFailureMessage(new Error("handler_failed: ChatEventTooLarge")),
    couldNotSaveEntry
  );
});

test("an error name alone never reaches the person", () => {
  assert.equal(
    saveFailureMessage(new Error("handler_failed: SqliteWriteFailed")),
    couldNotSaveEntry
  );
  assert.equal(saveFailureMessage(new Error("Locked")), couldNotSaveEntry);
  assert.equal(saveFailureMessage(undefined), couldNotSaveEntry);
  assert.equal(saveFailureMessage(""), couldNotSaveEntry);
});

test("a sentence is shown as it is, without the handler code", () => {
  assert.equal(
    saveFailureMessage(new Error("Save did not return an entry id.")),
    "Save did not return an entry id."
  );
  assert.equal(
    saveFailureMessage(new Error("handler_failed: Sage is locked.")),
    "Sage is locked."
  );
});

// Node can't render the journal, so these read its source.
const journalProvider = readFileSync(
  new URL("../components/journal-provider.tsx", import.meta.url),
  "utf8"
);

// One `useCallback` in the provider, up to the next statement at its depth.
const nextStatement = /\n {2}(?:const |\/\/ |useEffect\()/u;
const asksSaveBeforeLeaving = /saveBeforeLeaving\(\)/u;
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

test("every way out of the open entry stops when its save fails", () => {
  for (const name of ["select", "startDraft", "showChat", "showMemories"]) {
    const body = callbackBody(name);
    assert.match(
      body,
      asksSaveBeforeLeaving,
      `${name} leaves the entry without checking that it saved`
    );
    assert.doesNotMatch(
      body,
      waitsForFlush,
      `${name} ignores whether the entry saved`
    );
  }
});

test("a flush whose answer is dropped never replaces the editor's text", () => {
  // Settings opens over the entry, and an import adds entries beside it.
  // Neither puts other text in the editor, so these two may go on after a
  // failed save. A third use needs the same reason, or `saveBeforeLeaving`.
  const dropped = journalProvider.match(dropsFlushAnswer) ?? [];
  assert.equal(dropped.length, 2);
  assert.match(callbackBody("showSettings"), waitsForFlush);
  assert.match(callbackBody("importEntries"), waitsForFlush);
});
