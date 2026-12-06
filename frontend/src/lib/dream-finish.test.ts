import assert from "node:assert/strict";
import test from "node:test";

import { dreamFinishMessage } from "./dream-finish.ts";

test("a run that found nothing says so", () => {
  assert.equal(dreamFinishMessage(0, 0, 0), "Dream finished. Nothing new.");
});

test("lines and topics read in the singular for one and the plural otherwise", () => {
  assert.equal(
    dreamFinishMessage(1, 1, 0),
    "Dream finished. Saved 1 line and found 1 topic."
  );
  assert.equal(
    dreamFinishMessage(3, 12, 0),
    "Dream finished. Saved 12 lines and found 3 topics."
  );
});

test("a count of zero is left out", () => {
  assert.equal(dreamFinishMessage(0, 1, 0), "Dream finished. Saved 1 line.");
  assert.equal(dreamFinishMessage(0, 5, 0), "Dream finished. Saved 5 lines.");
  assert.equal(dreamFinishMessage(1, 0, 0), "Dream finished. Found 1 topic.");
  assert.equal(dreamFinishMessage(2, 0, 0), "Dream finished. Found 2 topics.");
});

test("failures come first, and a run with failures and no result says only that", () => {
  assert.equal(
    dreamFinishMessage(1, 2, 1),
    "Dream finished with 1 failure. Saved 2 lines and found 1 topic."
  );
  assert.equal(dreamFinishMessage(0, 0, 3), "Dream finished with 3 failures.");
  assert.equal(
    dreamFinishMessage(0, 1, 2),
    "Dream finished with 2 failures. Saved 1 line."
  );
});
