import assert from "node:assert/strict";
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
