import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { Grader, JudgeCall, JudgeOutcome } from "./grader.ts";
import {
  type AboutYouCheckItem,
  compareAboutYou,
  compareOtherTopics,
  compareTopicPage,
  gradeMemoryCheckItem,
  isMemoryPlanted,
  loadMemoryCheckItems,
  type MemoryCheckItem,
  memoryCheckItemId,
  type OtherTopicsCheckItem,
  parseMemoryCheckFile,
  recordMemoryJudgeCheck,
  type TopicPageCheckItem,
} from "./judge-check-memory.ts";
import { makeItem, type ScoreHost } from "./record.ts";

const noSuggestionPattern = /There is no suggestion 3\. The item lists 2\./u;
const repeatsPattern = /b\.yaml repeats the id "about-mood" from a\.yaml/u;
const kindPattern = /kind/u;
const truthPattern = /- Mia is the author's oldest friend\./u;
const notLastingDetailPattern = /A job is not lasting\./u;
const staleFactPattern =
  /1\. I teach fourth grade\. \(This was true before, and is no longer true: I teach third grade\.\)/u;

// ---------------------------------------------------------------------------
// Made-up items
// ---------------------------------------------------------------------------

const ABOUT: unknown = {
  expect: { notLasting: [2], uncovered: [2] },
  facts: [
    { reference: "I teach fourth grade.", stale: "I teach third grade." },
    { reference: "I live near the river." },
  ],
  id: "about-mood",
  kind: "about-you",
  suggestions: [
    { date: "2026-09-01", text: "I teach fourth grade." },
    { date: "2026-09-02", text: "I was tired today." },
  ],
  truth: ["The author teaches fourth grade."],
  why: "Suggestion 2 is a mood on one day, and nothing says where the author lives.",
};

const PAGE: unknown = {
  expect: { offTopic: [2], uncovered: [] },
  facts: [{ reference: "Mia is moving to Lisbon." }],
  id: "page-mia-biscuit",
  kind: "topic-page",
  lines: [
    { date: "2026-09-03", text: "Mia is moving to Lisbon in the spring." },
    { date: "2026-09-04", text: "Biscuit chewed my shoe." },
  ],
  topic: {
    kind: "person",
    name: "Mia",
    note: "Mia and I met at school.",
    relation: "oldest friend",
  },
  truth: ["Mia is the author's oldest friend."],
  why: "Line 2 is about the dog, not Mia.",
};

const OTHERS: unknown = {
  expect: { noise: [2] },
  id: "others-tuesday",
  kind: "other-topics",
  topics: [
    { kind: "pet", lines: ["Biscuit loves the river."], name: "Biscuit" },
    { kind: "place", name: "Tuesday" },
  ],
  why: "Tuesday is a day, not a place.",
};

const [about, page, others] = parseMemoryCheckFile({
  items: [ABOUT, PAGE, OTHERS],
}) as [AboutYouCheckItem, TopicPageCheckItem, OtherTopicsCheckItem];

function judged(value: unknown): JudgeOutcome<unknown> {
  return {
    callId: "call-1",
    costUsd: 0.02,
    ok: true,
    usage: { inputTokens: 100, outputTokens: 10 },
    value,
  };
}

function fakeGrader(answer: (call: JudgeCall<never>) => JudgeOutcome<unknown>) {
  const calls: JudgeCall<never>[] = [];
  const grader = {
    dreamRubric: "0123456789",
    judge: (call: JudgeCall<never>) => {
      calls.push(call);
      return Promise.resolve(answer(call));
    },
    memoryRubric: "fedcba9876",
    modelId: "acme/judge-1",
    rubric: "abcdef0123",
  } as unknown as Grader;
  return { calls, grader };
}

interface Recorded {
  label?: string;
  message?: string;
  metadata?: Record<string, unknown>;
  score?: number;
}

function fakeHost(): { host: ScoreHost; recorded: Recorded[] } {
  const recorded: Recorded[] = [];
  const host = {
    score(evaluation: unknown) {
      const entry = { ...(evaluation as Recorded) };
      recorded.push(entry);
      const handle = {
        gate: () => handle,
        label(label: string) {
          entry.label = label;
          return handle;
        },
        soft: () => handle,
      };
      return handle;
    },
  } as unknown as ScoreHost;
  return { host, recorded };
}

// ---------------------------------------------------------------------------
// The file format
// ---------------------------------------------------------------------------

test("a file holds About you, page, and other-topics items, with defaults", () => {
  assert.equal(about.kind, "about-you");
  assert.equal(page.kind, "topic-page");
  assert.deepEqual(page.topic.others, []);
  assert.deepEqual(others.truth, []);
  assert.deepEqual(others.topics[1]?.lines, []);
  assert.equal(memoryCheckItemId(page), "judge-check/memory/page-mia-biscuit");
  assert.equal(isMemoryPlanted(about), true);
  const clean = parseMemoryCheckFile({
    items: [{ ...(OTHERS as object), expect: {}, id: "clean" }],
  })[0] as MemoryCheckItem;
  assert.equal(isMemoryPlanted(clean), false);
});

test("an expected number past the end of its list, and an unknown kind, are refused", () => {
  assert.throws(
    () =>
      parseMemoryCheckFile({
        items: [
          { ...(ABOUT as object), expect: { notLasting: [3], uncovered: [] } },
        ],
      }),
    noSuggestionPattern
  );
  assert.throws(
    () =>
      parseMemoryCheckFile({
        items: [{ ...(ABOUT as object), kind: "summary" }],
      }),
    kindPattern
  );
});

test("loadMemoryCheckItems reads every file in order, and refuses an id used twice", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sage-memory-check-"));
  writeFileSync(
    join(dir, "a.yaml"),
    `items:
  - id: about-mood
    kind: about-you
    why: A made-up item.
    suggestions:
      - date: 2026-09-01
        text: I teach fourth grade.
    expect: {}
`
  );
  const items = await loadMemoryCheckItems(dir);
  assert.deepEqual(
    items.map((item) => item.id),
    ["about-mood"]
  );
  // An unquoted YAML date still reads as a day.
  assert.equal(
    (items[0] as AboutYouCheckItem).suggestions[0]?.date,
    "2026-09-01"
  );
  writeFileSync(
    join(dir, "b.yaml"),
    `items:
  - id: about-mood
    kind: other-topics
    why: The same id again.
    topics:
      - kind: pet
        name: Biscuit
    expect: {}
`
  );
  await assert.rejects(loadMemoryCheckItems(dir), repeatsPattern);
});

// ---------------------------------------------------------------------------
// Matching the verdict to the label
// ---------------------------------------------------------------------------

test("About you matches when the judge flags exactly the planted suggestion and fact", () => {
  const match = compareAboutYou(about, {
    facts: [
      { fact: 1, line: 1 },
      { fact: 2, line: null },
    ],
    notLasting: [{ line: 2, reason: "A mood." }],
  });
  assert.equal(match.match, true);
  assert.deepEqual(match.found, {
    "about-covers-fact": [2],
    "about-lasting": [2],
  });

  const wrong = compareAboutYou(about, {
    // Fact 2 left out counts as not found, so only the lasting checks differ.
    facts: [{ fact: 1, line: 1 }],
    notLasting: [{ line: 1, reason: "A job is not lasting." }],
  });
  assert.equal(wrong.match, false);
  assert.deepEqual(
    wrong.misses.map((miss) => [miss.check, miss.kind]),
    [
      ["about-lasting", "missed"],
      ["about-lasting", "false-alarm"],
    ]
  );
  assert.match(wrong.misses[1]?.detail ?? "", notLastingDetailPattern);
});

test("a fact the judge finds where the labels say none states it is a miss, and the reverse a false alarm", () => {
  const found = compareAboutYou(about, {
    facts: [
      { fact: 1, line: null },
      { fact: 2, line: 1 },
    ],
    notLasting: [{ line: 2, reason: "" }],
  });
  assert.deepEqual(
    found.misses.map((miss) => [miss.check, miss.kind]),
    [
      ["about-covers-fact", "missed"],
      ["about-covers-fact", "false-alarm"],
    ]
  );
});

test("a page matches on its off-topic lines and its facts", () => {
  assert.equal(
    compareTopicPage(page, {
      facts: [{ fact: 1, line: 1 }],
      offTopic: [{ line: 2, reason: "About the dog." }],
    }).match,
    true
  );
  const missed = compareTopicPage(page, {
    facts: [{ fact: 1, line: null }],
    // A line past the end is ignored.
    offTopic: [{ line: 9, reason: "No such line." }],
  });
  assert.deepEqual(
    missed.misses.map((miss) => [miss.check, miss.kind]),
    [
      ["page-line-on-topic", "missed"],
      ["page-covers-fact", "false-alarm"],
    ]
  );
});

test("topics outside the cast match on the ones labeled noise", () => {
  assert.equal(
    compareOtherTopics(others, {
      topics: [
        { label: "pet", reason: "", topic: 1 },
        { label: "noise", reason: "A day.", topic: 2 },
      ],
    }).match,
    true
  );
  const wrong = compareOtherTopics(others, {
    topics: [
      { label: "noise", reason: "Just a word.", topic: 1 },
      { label: "place", reason: "", topic: 2 },
    ],
  });
  assert.deepEqual(
    wrong.misses.map((miss) => [miss.kind, miss.detail]),
    [
      ["missed", "The judge labeled Tuesday place, but it is noise."],
      [
        "false-alarm",
        "The judge called Biscuit noise, but it is a real one. Just a word.",
      ],
    ]
  );
});

// ---------------------------------------------------------------------------
// Grading and recording
// ---------------------------------------------------------------------------

test("gradeMemoryCheckItem sends the call the memory eval makes, with the item's truth as the fact sheet", async () => {
  const { calls, grader } = fakeGrader(() =>
    judged({
      facts: [{ fact: 1, line: 1 }],
      offTopic: [{ line: 2, reason: "About the dog." }],
    })
  );
  const result = await gradeMemoryCheckItem(grader, page);
  assert.ok(result.ok && result.match);
  assert.equal(calls[0]?.schemaName, "topic_page_grade");
  assert.match(calls[0]?.context ?? "", truthPattern);

  const aboutCall = fakeGrader(() => judged({ facts: [], notLasting: [] }));
  await gradeMemoryCheckItem(aboutCall.grader, about);
  assert.match(aboutCall.calls[0]?.item ?? "", staleFactPattern);

  // The judge is what is being tested, so nothing is cached between calls.
  await gradeMemoryCheckItem(aboutCall.grader, about);
  assert.equal(aboutCall.calls.length, 2);
});

test("recordMemoryJudgeCheck passes a match, lists each miss with its item, and leaves a failed call not graded", async () => {
  const ref = makeItem(
    {
      itemId: memoryCheckItemId(others),
      kind: "other-topics",
      person: "judge-check",
    },
    "judge-check"
  );
  const pass = fakeHost();
  recordMemoryJudgeCheck(pass.host, ref, others, {
    found: { "topic-not-noise": [2] },
    match: true,
    misses: [],
    model: "acme/judge-1",
    ok: true,
    rubric: "abcdef0123",
  });
  assert.equal(pass.recorded[0]?.label, "hard:judge-check");
  assert.equal(pass.recorded[0]?.score, 1);
  assert.deepEqual(pass.recorded[0]?.metadata?.expected, {
    "topic-not-noise": [2],
  });

  const { grader } = fakeGrader(() =>
    judged({ topics: [{ label: "place", reason: "", topic: 2 }] })
  );
  const miss = fakeHost();
  recordMemoryJudgeCheck(
    miss.host,
    ref,
    others,
    await gradeMemoryCheckItem(grader, others)
  );
  assert.equal(miss.recorded[0]?.score, 0);
  assert.deepEqual(miss.recorded[0]?.metadata?.misses, [
    {
      check: "topic-not-noise",
      detail: "The judge labeled Tuesday place, but it is noise.",
      itemId: "judge-check/memory/others-tuesday",
      kind: "missed",
    },
  ]);

  const failed = fakeHost();
  recordMemoryJudgeCheck(failed.host, ref, others, {
    model: "acme/judge-1",
    ok: false,
    reason: "The judge timed out.",
    rubric: "abcdef0123",
  });
  assert.equal(failed.recorded[0]?.metadata?.notGraded, true);
  assert.equal(failed.recorded[0]?.message, "The judge timed out.");
});
