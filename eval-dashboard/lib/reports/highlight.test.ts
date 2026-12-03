import assert from "node:assert/strict";
import test from "node:test";

import { highlightQuotes } from "./highlight.ts";

test("highlightQuotes cuts the text at each quote and keeps the keys", () => {
  const { segments, unplaced } = highlightQuotes("She said no, then left.", [
    { key: "b", quote: "then left" },
    { key: "a", quote: "said no" },
  ]);
  assert.deepEqual(unplaced, []);
  assert.deepEqual(segments, [
    { start: 0, text: "She " },
    { key: "a", start: 4, text: "said no" },
    { start: 11, text: ", " },
    { key: "b", start: 13, text: "then left" },
    { start: 22, text: "." },
  ]);
});

test("highlightQuotes finds a quote ignoring case, and leaves out one that is missing, empty, or overlapping", () => {
  const { segments, unplaced } = highlightQuotes("Keep Calm and carry on", [
    { key: 1, quote: "keep calm" },
    { key: 2, quote: "calm and" },
    { key: 3, quote: "absent" },
    { key: 4, quote: "" },
  ]);
  assert.deepEqual(unplaced, [3, 4, 2]);
  assert.deepEqual(
    segments.map((segment) => [segment.key, segment.text]),
    [
      [1, "Keep Calm"],
      [undefined, " and carry on"],
    ]
  );
});

test("highlightQuotes returns the whole text when there is nothing to mark", () => {
  assert.deepEqual(highlightQuotes("Plain text.", []), {
    segments: [{ start: 0, text: "Plain text." }],
    unplaced: [],
  });
  assert.deepEqual(highlightQuotes("", [{ key: "x", quote: "y" }]), {
    segments: [],
    unplaced: ["x"],
  });
});
