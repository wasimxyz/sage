import assert from "node:assert/strict";
import test from "node:test";

import {
  memoryHitDetail,
  memoryHitTarget,
  searchTabFor,
  settledSearchQuery,
  visibleHits,
} from "./search-hits.ts";

test("search opens on the results for the screen you are on", () => {
  assert.equal(searchTabFor("chat", true), "conversations");
  assert.equal(searchTabFor("journal", true), "journal");
  assert.equal(searchTabFor("memories", true), "memories");
});

test("search never opens on Memories without memory", () => {
  assert.equal(searchTabFor("memories", false), "conversations");
  assert.equal(searchTabFor("chat", false), "conversations");
});

test("settledSearchQuery on Journal is the journal stamp", () => {
  assert.equal(settledSearchQuery("journal", "fog", "", ""), "fog");
  assert.equal(settledSearchQuery("journal", "", "fog", "fog"), "");
});

test("settledSearchQuery on Conversations is the chat stamp", () => {
  assert.equal(settledSearchQuery("conversations", "mist", "fog", ""), "fog");
});

test("settledSearchQuery on Memories is the memory stamp", () => {
  assert.equal(settledSearchQuery("memories", "fog", "fog", "mist"), "mist");
  assert.equal(settledSearchQuery("memories", "", "", "fog", false), "");
});

test("settledSearchQuery on All needs every stamp to agree", () => {
  assert.equal(settledSearchQuery("all", "fog", "fog", "fog"), "fog");
  assert.equal(settledSearchQuery("all", "fog", "fog", ""), "");
  assert.equal(settledSearchQuery("all", "fog", "", "fog"), "");
  assert.equal(settledSearchQuery("all", "", "fog", "fog"), "");
  assert.equal(settledSearchQuery("all", "fo", "fo", "fo"), "fo");
});

test("settledSearchQuery on All ignores memory when memory is disabled", () => {
  assert.equal(settledSearchQuery("all", "fog", "fog", "", false), "fog");
  assert.equal(settledSearchQuery("all", "fog", "", "", false), "");
});

test("visibleHits follows the selected tab", () => {
  const journal = [{ id: 1 }];
  const conversations = [{ id: 2 }];
  const memories = [{ id: 3 }];
  assert.deepEqual(visibleHits("journal", journal, conversations, memories), [
    { kind: "journal", result: { id: 1 } },
  ]);
  assert.deepEqual(
    visibleHits("conversations", journal, conversations, memories),
    [{ kind: "conversation", result: { id: 2 } }]
  );
  assert.deepEqual(visibleHits("memories", journal, conversations, memories), [
    { kind: "memory", result: { id: 3 } },
  ]);
  assert.deepEqual(visibleHits("all", journal, conversations, memories), [
    { kind: "journal", result: { id: 1 } },
    { kind: "conversation", result: { id: 2 } },
    { kind: "memory", result: { id: 3 } },
  ]);
});

test("a Memories hit opens About you for topic 0 and the topic's pane for any other", () => {
  assert.deepEqual(memoryHitTarget({ topicId: 0 }), { tab: "about" });
  assert.deepEqual(memoryHitTarget({ topicId: 7 }), {
    tab: "topics",
    topicId: 7,
  });
});

test("a Memories hit says how it matched under the topic's name", () => {
  assert.equal(memoryHitDetail({ excerpt: "Priya", matched: "name" }), "");
  assert.equal(
    memoryHitDetail({ excerpt: "Danny", matched: "otherName" }),
    "Also called Danny"
  );
  assert.equal(
    memoryHitDetail({ excerpt: "Priya bakes\n  bread.", matched: "line" }),
    "Priya bakes bread."
  );
  assert.equal(
    memoryHitDetail({ excerpt: "Ask about the bakery.", matched: "note" }),
    "Your notes: Ask about the bakery."
  );
  assert.equal(memoryHitDetail({ excerpt: "  ", matched: "line" }), "");
});
