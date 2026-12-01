import assert from "node:assert/strict";
import test from "node:test";

import type { TopicLine } from "../bridge.ts";
import {
  aboutHeadings,
  aboutId,
  aboutIntro,
  addSuggestionPayload,
  dismissSuggestionPayload,
  groupAboutLines,
  removeKnownLine,
  restoreSuggestionPayload,
  suggestionsShownFirst,
  suggestionsToggleLabel,
  visibleSuggestions,
} from "./about-lines.ts";

function line(input: Partial<TopicLine> & { id: number }): TopicLine {
  return {
    edited: false,
    hidden: false,
    origin: "dream",
    pinned: false,
    sourceCount: 1,
    sources: [],
    suggested: false,
    text: "I like tea.",
    ...input,
  };
}

function suggestion(id: number): TopicLine {
  return line({ id, suggested: true });
}

test("the intro says Chat reads only what you add or write", () => {
  assert.ok(
    aboutIntro.startsWith("Chat reads only what you add or write here.")
  );
  assert.deepEqual(aboutHeadings, {
    dismissed: "Dismissed lines",
    known: "What Chat knows about you",
    suggested: "Suggested by Dream",
  });
});

test("groupAboutLines puts what Chat reads, the suggestions, and the dismissed apart", () => {
  const groups = groupAboutLines([
    line({ id: 9, origin: "user", pinned: true }),
    suggestion(8),
    line({ id: 7, pinned: true }),
    line({ hidden: true, id: 6 }),
    suggestion(5),
    line({ hidden: true, id: 4, pinned: true }),
  ]);
  assert.deepEqual(
    groups.known.map((item) => item.id),
    [9, 7]
  );
  assert.deepEqual(
    groups.suggested.map((item) => item.id),
    [8, 5]
  );
  assert.deepEqual(
    groups.dismissed.map((item) => item.id),
    [6, 4]
  );
});

test("a line that is not marked as a suggestion is one Chat reads", () => {
  // A line Dream picked and nobody added is marked by the native side. One
  // that is not marked is a line you wrote or added.
  const groups = groupAboutLines([
    line({ id: 1 }),
    line({ id: 2, suggested: true }),
  ]);
  assert.deepEqual(
    groups.known.map((item) => item.id),
    [1]
  );
  assert.deepEqual(
    groups.suggested.map((item) => item.id),
    [2]
  );
  assert.deepEqual(groupAboutLines([]), {
    dismissed: [],
    known: [],
    suggested: [],
  });
});

test("the suggestions show the newest 12 and fold the rest", () => {
  const many = Array.from({ length: 15 }, (_, index) => suggestion(index + 1));
  const folded = visibleSuggestions(many, false);
  assert.equal(suggestionsShownFirst, 12);
  assert.equal(folded.shown.length, 12);
  assert.equal(folded.shown[0]?.id, 1);
  assert.equal(folded.shown[11]?.id, 12);
  assert.equal(folded.folded, 3);
  assert.equal(folded.canExpand, true);
  assert.equal(suggestionsToggleLabel(folded.folded, false), "Show 3 more");

  const open = visibleSuggestions(many, true);
  assert.equal(open.shown.length, 15);
  assert.equal(open.folded, 0);
  assert.equal(open.canExpand, true);
  assert.equal(suggestionsToggleLabel(open.folded, true), "Show fewer");
});

test("twelve suggestions or fewer show whole with nothing to fold", () => {
  const twelve = Array.from({ length: 12 }, (_, index) =>
    suggestion(index + 1)
  );
  const view = visibleSuggestions(twelve, false);
  assert.equal(view.shown.length, 12);
  assert.equal(view.canExpand, false);
  assert.equal(view.folded, 0);
  assert.equal(visibleSuggestions([], false).shown.length, 0);
});

test("Add pins the suggestion, and Dismiss hides it, on About you", () => {
  assert.equal(aboutId, 0);
  assert.deepEqual(addSuggestionPayload(7), { id: 0, pinLines: [7] });
  assert.deepEqual(dismissSuggestionPayload(7), { hideLines: [7], id: 0 });
  assert.deepEqual(restoreSuggestionPayload(7), { id: 0, showLines: [7] });
});

test("Remove deletes a line you wrote and takes any other line back to the suggestions", () => {
  assert.deepEqual(removeKnownLine({ id: 3, origin: "user" }), {
    kind: "delete",
    payload: { hideLines: [3], id: 0 },
  });
  assert.deepEqual(removeKnownLine({ id: 4, origin: "dream" }), {
    kind: "unpin",
    payload: { id: 0, unpinLines: [4] },
  });
});
