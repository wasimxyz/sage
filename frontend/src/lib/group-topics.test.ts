import assert from "node:assert/strict";
import test from "node:test";

import type { TopicSummary } from "../bridge.ts";
import {
  findTopic,
  groupTopics,
  isTopicKind,
  lastMentionedLabel,
  mentionCountLabel,
  topicKindLabel,
  topicKinds,
} from "./group-topics.ts";

function topic(input: Partial<TopicSummary> & { id: number }): TopicSummary {
  return {
    firstLine: null,
    hasPage: true,
    hidden: false,
    kind: "person",
    lastMentionedOn: null,
    name: `Topic ${input.id}`,
    origin: "dream",
    otherNames: [],
    pinned: false,
    sourceCount: 3,
    ...input,
  };
}

test("groupTopics sorts topics into page, less often, and hidden", () => {
  const groups = groupTopics([
    topic({ id: 1, lastMentionedOn: "2026-11-01" }),
    topic({
      hasPage: false,
      id: 2,
      lastMentionedOn: "2026-11-02",
      sourceCount: 1,
    }),
    topic({ hidden: true, id: 3, lastMentionedOn: "2026-11-03" }),
    topic({ id: 4, lastMentionedOn: "2026-11-04", pinned: true }),
  ]);
  assert.deepEqual(
    groups.withPage.map((item) => item.id),
    [4, 1]
  );
  assert.deepEqual(
    groups.lessOften.map((item) => item.id),
    [2]
  );
  assert.deepEqual(
    groups.hidden.map((item) => item.id),
    [3]
  );
});

test("a hidden topic is only in Hidden, even when it has a page or is pinned", () => {
  const groups = groupTopics([
    topic({ hasPage: true, hidden: true, id: 1, pinned: true }),
    topic({ hasPage: false, hidden: true, id: 2 }),
  ]);
  assert.equal(groups.withPage.length, 0);
  assert.equal(groups.lessOften.length, 0);
  assert.deepEqual(groups.hidden.map((item) => item.id).sort(), [1, 2]);
});

test("every part lists the newest mention first and a topic never mentioned last", () => {
  const groups = groupTopics([
    topic({ id: 1, lastMentionedOn: null }),
    topic({ id: 2, lastMentionedOn: "2026-10-05" }),
    topic({ id: 3, lastMentionedOn: "2026-11-20" }),
    topic({ hasPage: false, id: 4, lastMentionedOn: "2026-09-01" }),
    topic({ hasPage: false, id: 5, lastMentionedOn: "2026-09-09" }),
    topic({ hidden: true, id: 6, lastMentionedOn: "2026-01-01" }),
    topic({ hidden: true, id: 7, lastMentionedOn: "2026-02-01" }),
  ]);
  assert.deepEqual(
    groups.withPage.map((item) => item.id),
    [3, 2, 1]
  );
  assert.deepEqual(
    groups.lessOften.map((item) => item.id),
    [5, 4]
  );
  assert.deepEqual(
    groups.hidden.map((item) => item.id),
    [7, 6]
  );
});

test("a tie on the day goes by name, then id, so the order holds between refreshes", () => {
  const groups = groupTopics([
    topic({ id: 9, lastMentionedOn: "2026-11-01", name: "sam" }),
    topic({ id: 8, lastMentionedOn: "2026-11-01", name: "Sam" }),
    topic({ id: 7, lastMentionedOn: "2026-11-01", name: "Ana" }),
  ]);
  assert.deepEqual(
    groups.withPage.map((item) => item.id),
    [7, 8, 9]
  );
});

test("groupTopics leaves the list it was given as it was", () => {
  const input = [
    topic({ id: 1, lastMentionedOn: "2026-01-01" }),
    topic({ id: 2, lastMentionedOn: "2026-02-01" }),
  ];
  groupTopics(input);
  assert.deepEqual(
    input.map((item) => item.id),
    [1, 2]
  );
});

test("an empty list makes three empty parts", () => {
  assert.deepEqual(groupTopics([]), {
    hidden: [],
    lessOften: [],
    withPage: [],
  });
});

test("findTopic finds a topic by id, and answers null for none or for a missing id", () => {
  const topics = [topic({ id: 1 }), topic({ id: 2 })];
  assert.equal(findTopic(topics, 2)?.id, 2);
  assert.equal(findTopic(topics, 3), null);
  assert.equal(findTopic(topics, null), null);
});

test("mentionCountLabel says none, one, and many", () => {
  assert.equal(mentionCountLabel(0), "No mentions");
  assert.equal(mentionCountLabel(1), "1 mention");
  assert.equal(mentionCountLabel(12), "12 mentions");
});

test("lastMentionedLabel uses the sidebar's words for a day", () => {
  const now = new Date(2026, 10, 30, 15, 30);
  assert.equal(lastMentionedLabel("2026-11-30", now), "Mentioned today");
  assert.equal(lastMentionedLabel("2026-11-29", now), "Mentioned yesterday");
  assert.equal(lastMentionedLabel("2026-11-27", now), "Mentioned 3 days ago");
  assert.equal(lastMentionedLabel("2026-11-09", now), "Mentioned 3 weeks ago");
  assert.equal(lastMentionedLabel("2026-08-30", now), "Mentioned 3 months ago");
  assert.equal(lastMentionedLabel("2024-11-30", now), "Mentioned 2 years ago");
});

test("lastMentionedLabel is empty when no source names the topic", () => {
  const now = new Date(2026, 10, 30);
  assert.equal(lastMentionedLabel(null, now), "");
  assert.equal(lastMentionedLabel("", now), "");
});

test("lastMentionedLabel turns over at local midnight", () => {
  assert.equal(
    lastMentionedLabel("2026-11-30", new Date(2026, 10, 30, 23, 59)),
    "Mentioned today"
  );
  assert.equal(
    lastMentionedLabel("2026-11-30", new Date(2026, 11, 1, 0, 1)),
    "Mentioned yesterday"
  );
});

test("kinds have labels, and isTopicKind accepts only those four", () => {
  assert.deepEqual([...topicKinds], ["person", "place", "pet", "project"]);
  assert.equal(topicKindLabel("person"), "Person");
  assert.equal(topicKindLabel("project"), "Project");
  for (const kind of topicKinds) {
    assert.equal(isTopicKind(kind), true);
  }
  assert.equal(isTopicKind("thing"), false);
  assert.equal(isTopicKind(null), false);
});
