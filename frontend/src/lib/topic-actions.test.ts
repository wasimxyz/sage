import assert from "node:assert/strict";
import test from "node:test";

import type { TopicSummary } from "../bridge.ts";
import {
  deleteLineConfirmation,
  mergeCandidates,
  mergeConfirmation,
  mergeRequest,
  mergeToast,
  removeActionLabel,
  removeConfirmation,
  removeToast,
} from "./topic-actions.ts";

function topic(
  input: Partial<TopicSummary> & { id: number; name: string }
): TopicSummary {
  return {
    firstLine: null,
    hasPage: true,
    hidden: false,
    kind: "person",
    lastMentionedOn: null,
    origin: "dream",
    otherNames: [],
    pinned: false,
    sourceCount: 3,
    ...input,
  };
}

const topics = [
  topic({ id: 1, name: "Sam" }),
  topic({ id: 2, name: "mom" }),
  topic({ hidden: true, id: 3, name: "Alex" }),
  topic({
    hasPage: false,
    id: 4,
    kind: "place",
    name: "Austin",
    sourceCount: 1,
  }),
];

test("mergeCandidates leaves out the open topic and hidden topics", () => {
  assert.deepEqual(
    mergeCandidates(topics, 1).map((item) => item.id),
    [4, 2]
  );
});

test("mergeCandidates lists by name, ignoring case, and keeps topics with no page", () => {
  assert.deepEqual(
    mergeCandidates(topics, 4).map((item) => item.name),
    ["mom", "Sam"]
  );
  assert.equal(
    mergeCandidates(topics, 1).some((item) => !item.hasPage),
    true
  );
});

test("mergeCandidates is empty when the open topic is the only one", () => {
  assert.deepEqual(mergeCandidates([topic({ id: 1, name: "Sam" })], 1), []);
});

test("the open topic is the one that stays: the one you pick folds into it", () => {
  assert.deepEqual(mergeRequest(1, 2), { from: 2, into: 1 });
});

test("the merge question names both topics and says which one stays", () => {
  const copy = mergeConfirmation("Mom", "Mama");
  assert.equal(copy.title, "Merge “Mama” into “Mom”?");
  assert.ok(copy.description.includes("“Mama”"));
  assert.ok(copy.description.includes("“Mom”"));
  assert.ok(copy.description.includes("another name for “Mom”"));
  assert.ok(copy.description.includes("cannot undo"));
  assert.equal(copy.confirmLabel, "Merge");
});

test("the merge question collapses spacing in a name", () => {
  assert.equal(
    mergeConfirmation("  Big  Sur ", "Sur").title,
    "Merge “Sur” into “Big Sur”?"
  );
});

test("picking, confirming, and sending a merge agree on the two topics", () => {
  const [, open] = topics;
  assert.ok(open);
  const [picked] = mergeCandidates(topics, open.id);
  assert.ok(picked);
  const copy = mergeConfirmation(open.name, picked.name);
  const request = mergeRequest(open.id, picked.id);
  assert.equal(copy.title, `Merge “${picked.name}” into “${open.name}”?`);
  assert.equal(request.into, open.id);
  assert.equal(request.from, picked.id);
  assert.equal(
    mergeToast(open.name, picked.name),
    `Merged “${picked.name}” into “${open.name}”.`
  );
});

test("a topic you made is deleted, with a question that says it cannot be undone", () => {
  const copy = removeConfirmation({ name: "Big Sur", origin: "user" });
  assert.equal(copy.title, "Delete “Big Sur”?");
  assert.equal(copy.confirmLabel, "Delete");
  assert.ok(copy.description.includes("cannot undo"));
  assert.equal(removeActionLabel("user"), "Delete topic");
});

test("a topic Dream made is hidden, and the question says where to show it again", () => {
  const copy = removeConfirmation({ name: "Sam", origin: "dream" });
  assert.equal(copy.title, "Hide “Sam”?");
  assert.equal(copy.confirmLabel, "Hide");
  assert.ok(copy.description.includes("does not make it again"));
  assert.ok(copy.description.includes("Hidden"));
  assert.equal(removeActionLabel("dream"), "Hide topic");
});

test("the toast after a remove follows what the native side did", () => {
  assert.equal(removeToast("Big Sur", true), "Deleted “Big Sur”.");
  assert.equal(removeToast("Sam", false), "Hid “Sam”. Find it under Hidden.");
});

test("deleting a line you wrote asks first", () => {
  const copy = deleteLineConfirmation();
  assert.equal(copy.title, "Delete this line?");
  assert.equal(copy.confirmLabel, "Delete");
});
