import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { addLine, addTopic, memoryDb, REPO_ROOT } from "./memory-fixtures.ts";
import {
  appearsInText,
  hasPage,
  MAX_SOURCES,
  MAX_TOPICS,
  type MemoryTopic,
  MIN_SEARCH_WORDS,
  namedIn,
  normalizeName,
  PAGE_MIN_SOURCES,
  readMemoryStore,
  topicForName,
  wordCount,
} from "./memory-store.ts";

const encryptedPattern = /encrypted/u;

function fixtureDb(): string {
  const { db, path } = memoryDb();
  addTopic(db, { id: 1, mentions: 4, name: "Mia" });
  addTopic(db, { id: 2, kind: "pet", mentions: 1, name: "Biscuit" });
  addTopic(db, { id: 3, kind: "place", name: "Lisbon", pinned: true });
  addTopic(db, { hidden: true, id: 4, mentions: 5, name: "Tuesday" });
  db.prepare(
    "INSERT INTO topic_alias (id, topic_id, alias, origin) VALUES (1, 1, 'Mimi', 'dream'), (2, 1, 'M', 'user')"
  ).run();
  addLine(db, {
    id: 1,
    saidOn: ["2026-09-03", "2026-09-10"],
    text: "Mia and I stopped talking.",
    topicId: 1,
  });
  addLine(db, { hidden: true, id: 2, text: "A hidden line.", topicId: 1 });
  addLine(db, {
    id: 3,
    text: "Mia moved to Lisbon.",
    topicId: 1,
    updatedAt: "2026-10-05T09:30:00.000Z",
  });
  addLine(db, {
    id: 4,
    saidOn: ["2026-08-01"],
    text: "I teach third grade.",
    topicId: null,
  });
  addLine(db, {
    id: 5,
    pinned: true,
    saidOn: ["2026-08-02"],
    text: "I run most mornings.",
    topicId: null,
  });
  addLine(db, {
    id: 6,
    origin: "user",
    text: "I wrote this one myself.",
    topicId: null,
  });
  addLine(db, {
    hidden: true,
    id: 7,
    text: "A hidden suggestion.",
    topicId: null,
  });
  db.close();
  return path;
}

test("readMemoryStore reads topics, other names, sources, lines, and About you", () => {
  const store = readMemoryStore(fixtureDb());
  assert.deepEqual(
    store.topics.map((topic) => [
      topic.id,
      topic.name,
      topic.kind,
      topic.sources,
      topic.pinned,
      topic.hidden,
    ]),
    [
      [1, "Mia", "person", 4, false, false],
      [2, "Biscuit", "pet", 1, false, false],
      [3, "Lisbon", "place", 0, true, false],
      [4, "Tuesday", "person", 5, false, true],
    ]
  );
  const [mia] = store.topics;
  assert.deepEqual(mia.others, ["Mimi", "M"]);
  // Hidden lines are left out. A line's date is its newest source, else the day it changed.
  assert.deepEqual(
    mia.lines.map((line) => [line.id, line.date, line.text]),
    [
      [1, "2026-09-10", "Mia and I stopped talking."],
      [3, "2026-10-05", "Mia moved to Lisbon."],
    ]
  );
  // About you is Dream's lines with no topic, added or not, and never a hidden one.
  assert.deepEqual(
    store.about.map((line) => [line.id, line.pinned, line.text]),
    [
      [4, false, "I teach third grade."],
      [5, true, "I run most mornings."],
    ]
  );
});

test("readMemoryStore refuses encrypted text", () => {
  const { db, path } = memoryDb();
  addTopic(db, { id: 1, name: "sage:v1:abcdef" });
  db.close();
  assert.throws(() => readMemoryStore(path), encryptedPattern);
});

test("readMemoryStore leaves the file as it was", () => {
  const path = fixtureDb();
  const before = readFileSync(path);
  readMemoryStore(path);
  assert.deepEqual(readFileSync(path), before);
});

test("hasPage: pinned, or enough sources, and never hidden", () => {
  const topic = { hidden: false, pinned: false, sources: PAGE_MIN_SOURCES };
  assert.equal(hasPage(topic), true);
  assert.equal(hasPage({ ...topic, sources: PAGE_MIN_SOURCES - 1 }), false);
  assert.equal(hasPage({ ...topic, pinned: true, sources: 0 }), true);
  assert.equal(hasPage({ ...topic, hidden: true }), false);
  assert.equal(hasPage({ ...topic, hidden: true, pinned: true }), false);
});

test("normalizeName folds names the way the core compares them", () => {
  assert.equal(normalizeName("Mia"), "mia");
  assert.equal(normalizeName("Mia's"), "mia");
  assert.equal(normalizeName("Mia’s"), "mia");
  assert.equal(normalizeName("“Theo”,"), "theo");
  assert.equal(normalizeName("  Biscuit   the\tdog. "), "biscuit the dog");
  assert.equal(normalizeName("O’Brien"), "o'brien");
  assert.equal(normalizeName("(Lisbon)"), "lisbon");
});

test("appearsInText finds whole names, and keeps the capitals of a capitalized name", () => {
  assert.equal(appearsInText("I saw Mia today.", "Mia"), true);
  assert.equal(appearsInText("Back from Miami.", "Mia"), false);
  assert.equal(appearsInText("talked to mia", "Mia"), false);
  assert.equal(appearsInText("Mom called.", "mom"), true);
  assert.equal(appearsInText("Took Mom's car.", "Mom"), true);
  assert.equal(appearsInText("Took Mom’s car.", "Mom"), true);
  assert.equal(
    appearsInText("A week in\nLisbon  Old Town.", "Lisbon Old Town"),
    true
  );
  assert.equal(appearsInText("Mia", ""), false);
});

test("namedIn reads the other names too", () => {
  const topic = { name: "Mia", others: ["Mimi"] };
  assert.equal(namedIn(topic, "Lunch with Mimi."), true);
  assert.equal(namedIn(topic, "Lunch with Sam."), false);
});

test("wordCount splits on spaces, tabs, and line breaks", () => {
  assert.equal(wordCount("what about her?"), 3);
  assert.equal(wordCount("  one\ttwo\nthree  four "), 4);
  assert.equal(wordCount(""), 0);
});

test("topicForName picks the topic most sources mention, by name or other name, never hidden", () => {
  const topic = (
    fields: Partial<MemoryTopic> & { id: number }
  ): MemoryTopic => ({
    hidden: false,
    kind: "person",
    lines: [],
    name: "",
    origin: "dream",
    others: [],
    pinned: false,
    sources: 0,
    ...fields,
  });
  const topics = [
    topic({ id: 1, name: "Mia", sources: 2 }),
    topic({ id: 2, name: "Mimi", others: ["Mia's"], sources: 5 }),
    topic({ hidden: true, id: 3, name: "Mia", sources: 9 }),
  ];
  assert.equal(topicForName(topics, "Mia")?.id, 2);
  assert.equal(topicForName(topics, "Mimi")?.id, 2);
  assert.equal(topicForName(topics, "Theo"), undefined);
  assert.equal(topicForName(topics, "  "), undefined);
});

// The numbers recall runs by are copied from the core. This fails when one moves.
test("the copied numbers match src/topics.zig and src/recall.zig", () => {
  const read = (file: string) =>
    readFileSync(join(REPO_ROOT, "src", file), "utf8");
  const constant = (source: string, name: string): number => {
    const match = new RegExp(`pub const ${name}: usize = (\\d+);`, "u").exec(
      source
    );
    assert.ok(match, `${name} is not in the source any more.`);
    return Number(match[1]);
  };
  const topics = read("topics.zig");
  const recall = read("recall.zig");
  assert.equal(constant(topics, "page_min_sources"), PAGE_MIN_SOURCES);
  assert.equal(constant(recall, "min_search_words"), MIN_SEARCH_WORDS);
  assert.equal(constant(recall, "max_topics"), MAX_TOPICS);
  assert.equal(constant(recall, "max_sources"), MAX_SOURCES);
});
