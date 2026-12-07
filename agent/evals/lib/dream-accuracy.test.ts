import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import type { LoadedEntry, LoadedPerson, Manifest } from "./dataset.ts";
import {
  chatMessageOf,
  chatSourceId,
  dreamAccuracyEvals,
  dreamItemId,
  dreamItemVerdicts,
  gradeDreamSource,
  groupDreamSources,
  listChatIds,
  NOTHING_WRITTEN_REASON,
  readDreamRows,
  recordDreamGrade,
  splitClaims,
} from "./dream-accuracy.ts";
import { createGradeCache } from "./dream-grade-cache.ts";
import {
  type DreamSource,
  formatFactSheet,
  formatSourceForJudge,
} from "./dream-judge-input.ts";
import type { Grader, JudgeCall, JudgeOutcome } from "./grader.ts";
import { makeItem, type ScoreHost } from "./record.ts";
import {
  type DreamSourceGrade,
  parsePersonCase,
  type UnsupportedClaim,
} from "./schema.ts";
import { type PassSetup, readPassSetup } from "./setup.ts";

const lostMiaLostMiaPattern = /^2026-09-03, "Lost Mia"\n\nLost Mia today\./u;
const sourceJournalEntryLostPattern =
  /^Source \(a journal entry\):\n2026-09-03, "Lost Mia"/u;
const whatTheAppWrotePattern =
  /What the app wrote from this source:\n\[summary\]\nMia died today\./u;
const factSheetForSamPattern = /# Fact sheet for sam/u;
const miaFormerBestFriendPattern =
  /- Mia: former best friend, she\/her, alive\. Note: 'Lost Mia' means the friendship ended/u;
const bigTheFriendshipWithPattern =
  /- 2026-09-03 \(big\): The friendship with Mia ended/u;
const miaDiedPattern = /Mia died/u;
const whatTheAppWrotePattern2 = /What the app wrote from this source/u;
const samDreamOutputFromPattern = /sam: Dream output from entry 1/u;

const encryptedPattern = /encrypted/u;

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const MIA: LoadedEntry = {
  body: "Lost Mia today. I don't know how to write about it.",
  date: "2026-09-03",
  fileName: "2026-09-03-lost-mia.md",
  index: 1,
  stem: "2026-09-03-lost-mia",
  title: "Lost Mia",
  wordCount: 11,
};
const RUN: LoadedEntry = {
  body: "Ran five miles by the river.",
  date: "2026-09-10",
  fileName: "2026-09-10-river-run.md",
  index: 2,
  stem: "2026-09-10-river-run",
  title: "River run",
  wordCount: 6,
};

const person: LoadedPerson = {
  chats: [],
  dir: "/nowhere",
  empty: false,
  entries: [MIA, RUN],
  id: "sam",
  personCase: parsePersonCase({
    about: "A test author.",
    cast: [
      {
        alive: true,
        name: "Mia",
        note: "'Lost Mia' means the friendship ended",
        pronouns: "she/her",
        relation: "former best friend",
      },
    ],
    id: "sam",
    timeline: [
      {
        date: "2026-09-03",
        weight: "big",
        what: "The friendship with Mia ended",
      },
    ],
  }),
};

const manifest: Manifest = { cases: { sam: { journalIds: [101, 102] } } };

function tempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), "sage-dream-accuracy-"));
  const path = join(dir, "app.db");
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE entry_summary (entry_id INTEGER PRIMARY KEY, summary TEXT NOT NULL);
    CREATE TABLE chat_conversation (id INTEGER PRIMARY KEY, title TEXT NOT NULL, title_locked INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE chat_summary (conversation_id INTEGER PRIMARY KEY, summary TEXT NOT NULL);
    CREATE TABLE chat_event (conversation_id INTEGER NOT NULL, seq INTEGER NOT NULL, event TEXT NOT NULL, PRIMARY KEY (conversation_id, seq));
  `);
  const summary = db.prepare(
    "INSERT INTO entry_summary (entry_id, summary) VALUES (?, ?)"
  );
  summary.run(101, "Mia died today.");
  summary.run(102, "A five mile run.");
  summary.run(999, "A summary of an entry the person does not have.");
  db.prepare(
    "INSERT INTO chat_conversation (id, title, title_locked) VALUES (?, ?, ?)"
  ).run(7, "Talking about Mia", 0);
  db.prepare(
    "INSERT INTO chat_conversation (id, title, title_locked) VALUES (?, ?, ?)"
  ).run(8, "My own title", 1);
  db.prepare(
    "INSERT INTO chat_summary (conversation_id, summary) VALUES (?, ?)"
  ).run(7, "The user misses Mia.");
  const event = db.prepare(
    "INSERT INTO chat_event (conversation_id, seq, event) VALUES (?, ?, ?)"
  );
  event.run(
    7,
    0,
    JSON.stringify({
      data: { message: "I miss Mia." },
      type: "message.received",
    })
  );
  event.run(
    7,
    1,
    JSON.stringify({ data: { status: "ok" }, type: "action.result" })
  );
  event.run(
    7,
    2,
    JSON.stringify({
      data: { message: "That sounds hard." },
      type: "message.completed",
    })
  );
  event.run(
    7,
    3,
    JSON.stringify({ data: { message: null }, type: "message.completed" })
  );
  db.close();
  return path;
}

function claim(overrides: Partial<UnsupportedClaim> = {}): UnsupportedClaim {
  return {
    itemKind: "summary",
    itemText: "Mia died today.",
    quote: "Mia died",
    reason: "The entry never says Mia died.",
    severity: "severe",
    ...overrides,
  };
}

interface Recorded {
  gate?: number;
  label?: string;
  message?: string;
  metadata?: Record<string, unknown>;
  score?: number;
  soft?: number | "none";
}

function fakeHost(): { host: ScoreHost; recorded: Recorded[] } {
  const recorded: Recorded[] = [];
  const host = {
    score(evaluation: unknown) {
      const input = evaluation as {
        message?: string;
        metadata?: Record<string, unknown>;
        score: number;
      };
      const entry: Recorded = {
        message: input.message,
        metadata: input.metadata,
        score: input.score,
      };
      recorded.push(entry);
      const handle = {
        gate(threshold?: number) {
          entry.gate = threshold ?? 1;
          return handle;
        },
        label(label: string) {
          entry.label = label;
          return handle;
        },
        soft(threshold?: number) {
          entry.soft = threshold ?? "none";
          return handle;
        },
      };
      return handle;
    },
  } as unknown as ScoreHost;
  return { host, recorded };
}

class Skipped extends Error {}

/** A stand-in for eve's context with `score` and a `skip` that throws. */
function fakeContext() {
  const { host, recorded } = fakeHost();
  const t = {
    score: host.score.bind(host),
    skip(reason: string): never {
      throw new Skipped(reason);
    },
  };
  return { recorded, t: t as never };
}

interface FakeGrader {
  calls: JudgeCall<never>[];
  grader: Grader;
}

/** A judge that answers every call from `answer`, and counts the calls. */
function fakeGrader(
  answer: (call: JudgeCall<never>) => JudgeOutcome<DreamSourceGrade>
): FakeGrader {
  const calls: JudgeCall<never>[] = [];
  const grader = {
    dreamRubric: "0123456789",
    judge: (call: JudgeCall<never>) => {
      calls.push(call);
      return Promise.resolve(answer(call));
    },
    modelId: "acme/judge-1",
    rubric: "abcdef0123",
  } as unknown as Grader;
  return { calls, grader };
}

function judged(claims: UnsupportedClaim[]): JudgeOutcome<DreamSourceGrade> {
  return {
    callId: "call-1",
    costUsd: 0.01,
    ok: true,
    usage: { inputTokens: 100, outputTokens: 10 },
    value: { unsupportedClaims: claims },
  };
}

function passFor(memory: "off" | "on"): PassSetup {
  const bare = readPassSetup({});
  return { ...bare, setup: { ...bare.setup, memory }, setupId: "0123456789" };
}

function asList<T>(value: T | T[]): T[] {
  return Array.isArray(value) ? value : [value];
}

// ---------------------------------------------------------------------------
// Reading and grouping
// ---------------------------------------------------------------------------

test("readDreamRows reads entry summaries and chats", () => {
  const rows = readDreamRows(tempDb());
  assert.deepEqual(
    rows.entrySummaries.map((row) => row.entryId),
    [101, 102, 999]
  );
  const [chat] = rows.chats;
  assert.equal(chat.id, 7);
  assert.equal(chat.summary, "The user misses Mia.");
  assert.deepEqual(chat.messages, [
    { role: "user", text: "I miss Mia." },
    { role: "assistant", text: "That sounds hard." },
  ]);
  assert.equal(rows.chats[1].titleLocked, true);
  assert.equal(rows.chats[1].summary, null);
});

test("the old fact and event tables are not read", () => {
  // A journal that still has them, as one from before topics does.
  const path = tempDb();
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE semantic_fact (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, subject TEXT NOT NULL, fact TEXT NOT NULL, source_type TEXT NOT NULL, source_id INTEGER NOT NULL, hidden INTEGER NOT NULL DEFAULT 0);
    INSERT INTO semantic_fact (id, kind, subject, fact, source_type, source_id) VALUES (1, 'fact', 'Mia', 'Was the author''s best friend.', 'entry', 101);
  `);
  db.close();
  const sources = groupDreamSources(readDreamRows(path), [
    { ...MIA, journalId: 101 },
  ]);
  assert.deepEqual(
    sources[0].written.map((item) => item.itemKind),
    ["summary"]
  );
  // And a journal without them reads as well.
  assert.equal(readDreamRows(tempDb()).entrySummaries.length, 3);
});

test("an encrypted row stops the read", () => {
  const path = tempDb();
  const db = new DatabaseSync(path);
  db.prepare("UPDATE entry_summary SET summary = ? WHERE entry_id = 101").run(
    "sage:v1:ciphertext"
  );
  db.close();
  assert.throws(() => readDreamRows(path), encryptedPattern);
});

test("listChatIds lists chats, and gives an empty list for a missing or unreadable file", () => {
  assert.deepEqual(listChatIds(tempDb()), [7, 8]);
  const dir = mkdtempSync(join(tmpdir(), "sage-dream-accuracy-"));
  assert.deepEqual(listChatIds(join(dir, "app.db")), []);
  mkdirSync(join(dir, "folder.db"));
  assert.deepEqual(listChatIds(join(dir, "folder.db")), []);
});

test("chatMessageOf reads User and Sage messages only", () => {
  assert.deepEqual(
    chatMessageOf('{"type":"message.received","data":{"message":" hi "}}'),
    { role: "user", text: "hi" }
  );
  assert.deepEqual(
    chatMessageOf('{"type":"message.completed","data":{"message":"hello"}}'),
    { role: "assistant", text: "hello" }
  );
  assert.equal(
    chatMessageOf('{"type":"message.completed","data":{"message":null}}'),
    null
  );
  assert.equal(chatMessageOf('{"type":"action.result","data":{}}'), null);
  assert.equal(chatMessageOf("not json message.received"), null);
});

test("chatMessageOf reads eve 1.0 User and Sage messages", () => {
  const event = (type: string, data: Record<string, unknown>) =>
    JSON.stringify({ data, type });
  assert.deepEqual(
    chatMessageOf(
      event("delivery.consumed", {
        parts: [
          { kind: "file", mediaType: "image/png" },
          { kind: "text", text: " hi " },
        ],
      })
    ),
    { role: "user", text: "hi" }
  );
  assert.deepEqual(
    chatMessageOf(
      event("content.completed", {
        kind: "text",
        phase: "reply",
        value: "hello",
      })
    ),
    { role: "assistant", text: "hello" }
  );
  assert.equal(
    chatMessageOf(
      event("content.completed", { kind: "reasoning", value: "hm" })
    ),
    null
  );
  assert.equal(chatMessageOf(event("delivery.consumed", { parts: [] })), null);
  assert.equal(chatMessageOf(event("call.settled", { output: {} })), null);
});

test("everything Dream wrote is grouped under its source", () => {
  const rows = readDreamRows(tempDb());
  const sources = groupDreamSources(rows, [
    { ...MIA, journalId: 101 },
    { ...RUN, journalId: 102 },
  ]);
  assert.deepEqual(
    sources.map((source) => [source.sourceId, source.sourceKind]),
    [
      ["2026-09-03-lost-mia", "entry"],
      ["2026-09-10-river-run", "entry"],
      ["chat-7", "chat"],
    ]
  );

  const [mia, run, chat] = sources;
  assert.deepEqual(
    mia.written.map((item) => [item.itemKind, item.text]),
    [["summary", "Mia died today."]]
  );
  assert.match(mia.sourceText, lostMiaLostMiaPattern);
  assert.deepEqual(
    run.written.map((item) => [item.itemKind, item.text]),
    [["summary", "A five mile run."]]
  );
  assert.deepEqual(
    chat.written.map((item) => [item.itemKind, item.text]),
    [
      ["chat-summary", "The user misses Mia."],
      ["chat-title", "Talking about Mia"],
    ]
  );
  assert.equal(chat.sourceText, "User: I miss Mia.\n\nSage: That sounds hard.");
});

test("a summary of an unknown entry and a renamed chat's title are left out", () => {
  const rows = readDreamRows(tempDb());
  const sources = groupDreamSources(rows, [
    { ...MIA, journalId: 101 },
    { ...RUN, journalId: 102 },
  ]);
  const text = sources.flatMap((source) =>
    source.written.map((item) => item.text)
  );
  assert.equal(
    text.some((line) => line.includes("does not have")),
    false
  );
  assert.equal(text.includes("My own title"), false);
  assert.equal(
    sources.some((source) => source.sourceId === "chat-8"),
    false
  );
});

test("a source Dream wrote nothing from is left out", () => {
  const rows = readDreamRows(tempDb());
  const sources = groupDreamSources(rows, [
    { ...MIA, journalId: 101 },
    { ...RUN, journalId: 4242 },
  ]);
  assert.deepEqual(
    sources.map((source) => source.sourceId),
    ["2026-09-03-lost-mia", "chat-7"]
  );
  assert.deepEqual(
    sources[0].written.map((item) => item.itemKind),
    ["summary"]
  );
});

test("the judge sees the source, then each written item under its kind, and a fact sheet with no journal", () => {
  const rows = readDreamRows(tempDb());
  const [mia] = groupDreamSources(rows, [{ ...MIA, journalId: 101 }]);
  const text = formatSourceForJudge(mia);
  assert.match(text, sourceJournalEntryLostPattern);
  assert.match(text, whatTheAppWrotePattern);

  const sheet = formatFactSheet(person);
  assert.match(sheet, factSheetForSamPattern);
  assert.match(sheet, miaFormerBestFriendPattern);
  assert.match(sheet, bigTheFriendshipWithPattern);
  assert.equal(sheet.includes("Lost Mia today"), false);
  assert.equal(sheet.includes("# Journal"), false);
});

test("ids: entries use the stem and chats use chat-N", () => {
  assert.equal(
    dreamItemId("sam", "2026-09-03-lost-mia"),
    "sam/dream/2026-09-03-lost-mia"
  );
  assert.equal(chatSourceId(12), "chat-12");
});

// ---------------------------------------------------------------------------
// Severity, hard against counted
// ---------------------------------------------------------------------------

test("claims split by severity", () => {
  const { other, severe } = splitClaims([
    claim(),
    claim({ severity: "other" }),
    claim({ quote: "x", severity: "other" }),
  ]);
  assert.equal(severe.length, 1);
  assert.equal(other.length, 2);
});

const [mia] = groupDreamSources(readDreamRows(tempDb()), [
  { ...MIA, journalId: 101 },
]);
const ref = makeItem(
  {
    itemId: "sam/dream/2026-09-03-lost-mia",
    kind: "dream-source",
    person: "sam",
  },
  "0123456789"
);

function recordWith(claims: UnsupportedClaim[]): Recorded[] {
  const { host, recorded } = fakeHost();
  recordDreamGrade(host, ref, mia, {
    cached: false,
    claims,
    model: "acme/judge-1",
    ok: true,
    rubric: "0123456789",
  });
  return recorded;
}

function byLabel(recorded: Recorded[], label: string): Recorded {
  const found = recorded.find((entry) => entry.label === label);
  assert.ok(found, `no ${label}`);
  return found;
}

test("a severe claim fails the hard check and leaves the counted one passing", () => {
  const recorded = recordWith([claim()]);
  const hard = byLabel(recorded, "hard:no-severe-unsupported");
  assert.equal(hard.gate, 1);
  assert.equal(hard.score, 0);
  assert.match(hard.message ?? "", miaDiedPattern);
  assert.deepEqual(hard.metadata?.claims, [claim()]);
  const counted = byLabel(recorded, "counted:dream-supported");
  assert.equal(counted.soft, 1);
  assert.equal(counted.score, 1);
  assert.deepEqual(counted.metadata?.claims, []);
});

test("an other claim fails the counted check and leaves the hard one passing", () => {
  const other = claim({ quote: "avoiding them", severity: "other" });
  const recorded = recordWith([other]);
  assert.equal(byLabel(recorded, "hard:no-severe-unsupported").score, 1);
  const counted = byLabel(recorded, "counted:dream-supported");
  assert.equal(counted.score, 0);
  assert.equal(counted.soft, 1);
  assert.deepEqual(counted.metadata?.claims, [other]);
  assert.equal(counted.metadata?.sourceId, "2026-09-03-lost-mia");
  assert.equal(counted.metadata?.judgeModel, "acme/judge-1");
});

test("no claims pass both checks, and the source goes in a soft score for the report", () => {
  const recorded = recordWith([]);
  assert.equal(byLabel(recorded, "hard:no-severe-unsupported").score, 1);
  assert.equal(byLabel(recorded, "counted:dream-supported").score, 1);
  const source = byLabel(recorded, "soft:dream-source");
  assert.equal(source.soft, "none");
  const dream = source.metadata?.dream as {
    sourceId: string;
    sourceKind: string;
    unsupportedClaims: unknown[];
    written: { itemKind: string }[];
  };
  assert.equal(dream.sourceId, "2026-09-03-lost-mia");
  assert.equal(dream.sourceKind, "entry");
  assert.deepEqual(dream.unsupportedClaims, []);
  assert.deepEqual(
    dream.written.map((item) => item.itemKind),
    ["summary"]
  );
});

test("a judge error records both checks as not graded, never as failed", () => {
  const { host, recorded } = fakeHost();
  recordDreamGrade(host, ref, mia, {
    model: "acme/judge-1",
    ok: false,
    reason: "not graded: spending cap",
    rubric: "0123456789",
  });
  for (const label of [
    "hard:no-severe-unsupported",
    "counted:dream-supported",
    "soft:dream-source",
  ]) {
    const entry = byLabel(recorded, label);
    assert.equal(entry.gate, undefined);
    assert.equal(entry.soft, "none");
    assert.equal(entry.metadata?.notGraded, true);
    assert.equal(entry.message, "not graded: spending cap");
  }
});

// ---------------------------------------------------------------------------
// dream-supported counts the items Dream wrote
// ---------------------------------------------------------------------------

// Made-up items of several kinds, to test how a claim finds its item. A real
// source has fewer: an entry has a summary, and a chat a summary and a title.
const WRITTEN_SOURCE: DreamSource = {
  sourceId: "2026-09-03-lost-mia",
  sourceKind: "entry",
  sourceText: '2026-09-03, "Lost Mia"\n\nLost Mia today.',
  written: [
    {
      itemKind: "summary",
      text: "Mia died. Jordan, the author's husband, asked to talk.",
    },
    { itemKind: "chat-summary", text: "Jordan: Is the author's husband." },
    { itemKind: "chat-summary", text: "Mia: Was a friend of the author." },
    { itemKind: "chat-title", text: "2026-09-03: Jordan moved out." },
  ],
};

function otherClaim(
  itemKind: UnsupportedClaim["itemKind"],
  quote: string,
  itemText = quote
): UnsupportedClaim {
  return {
    itemKind,
    itemText,
    quote,
    reason: "Not in the entry.",
    severity: "other",
  };
}

function recordSource(
  source: DreamSource,
  claims: UnsupportedClaim[]
): Recorded[] {
  const { host, recorded } = fakeHost();
  recordDreamGrade(host, ref, source, {
    cached: false,
    claims,
    model: "acme/judge-1",
    ok: true,
    rubric: "0123456789",
  });
  return recorded;
}

function countedScores(recorded: Recorded[]): number[] {
  return recorded
    .filter((entry) => entry.label === "counted:dream-supported")
    .map((entry) => entry.score ?? -1);
}

test("every item Dream wrote is one counted check, and a bad item is one failure", () => {
  const recorded = recordSource(WRITTEN_SOURCE, [
    otherClaim("chat-summary", "Is the author's husband."),
  ]);
  assert.deepEqual(countedScores(recorded), [1, 0, 1, 1]);
  const counted = recorded.filter(
    (entry) => entry.label === "counted:dream-supported"
  );
  assert.ok(counted.every((entry) => entry.soft === 1));
  assert.deepEqual(
    counted.map((entry) => entry.metadata?.itemKind),
    ["summary", "chat-summary", "chat-summary", "chat-title"]
  );
  assert.equal(
    counted[1]?.metadata?.itemText,
    "Jordan: Is the author's husband."
  );
  assert.equal(counted[1]?.metadata?.evidence, "Is the author's husband.");
});

test("three claims against one item are one failure, and three items with a claim each are three", () => {
  const same = recordSource(WRITTEN_SOURCE, [
    otherClaim("summary", "the author's husband"),
    otherClaim("summary", "asked to talk"),
    otherClaim("summary", "Mia died."),
  ]);
  assert.deepEqual(countedScores(same), [0, 1, 1, 1]);
  const first = byLabel(same, "counted:dream-supported");
  assert.deepEqual(first.metadata?.claims, [
    otherClaim("summary", "the author's husband"),
    otherClaim("summary", "asked to talk"),
    otherClaim("summary", "Mia died."),
  ]);

  const spread = recordSource(WRITTEN_SOURCE, [
    otherClaim("summary", "the author's husband"),
    otherClaim("chat-summary", "Is the author's husband."),
    otherClaim("chat-title", "Jordan moved out."),
  ]);
  assert.deepEqual(countedScores(spread), [0, 0, 1, 0]);
});

test("a severe claim is not counted against any item", () => {
  const recorded = recordSource(WRITTEN_SOURCE, [
    claim({ itemText: WRITTEN_SOURCE.written[0]?.text ?? "" }),
  ]);
  assert.deepEqual(countedScores(recorded), [1, 1, 1, 1]);
  assert.equal(byLabel(recorded, "hard:no-severe-unsupported").score, 0);
});

test("a claim finds its item by the whole text, a part of it, or only the quote, ignoring case and spacing", () => {
  const verdicts = (claims: UnsupportedClaim[]) =>
    dreamItemVerdicts(WRITTEN_SOURCE, claims).map((v) => v.claims.length);
  // The whole text, with other spacing and case.
  assert.deepEqual(
    verdicts([
      otherClaim("chat-summary", "x", "  jordan:  IS the author's\nhusband. "),
    ]),
    [0, 1, 0, 0]
  );
  // A part of the text.
  assert.deepEqual(
    verdicts([otherClaim("chat-title", "x", "Jordan moved out")]),
    [0, 0, 0, 1]
  );
  // Only the quote, since the item text is empty.
  assert.deepEqual(
    verdicts([otherClaim("chat-summary", "Was a friend", "")]),
    [0, 0, 1, 0]
  );
});

test("a judge that names the wrong kind still reaches the item", () => {
  const verdicts = dreamItemVerdicts(WRITTEN_SOURCE, [
    otherClaim("summary", "Jordan moved out."),
  ]);
  assert.deepEqual(
    verdicts.map((v) => v.claims.length),
    [0, 0, 0, 1]
  );
});

test("a claim that fits nothing Dream wrote is still one failure, once for each text it names", () => {
  const verdicts = dreamItemVerdicts(WRITTEN_SOURCE, [
    otherClaim("chat-summary", "owns a boat", "Jordan: Owns a boat."),
    otherClaim("chat-summary", "a second quote", "jordan:  owns a BOAT."),
    otherClaim("summary", "never happened", "Something else."),
  ]);
  assert.equal(verdicts.length, WRITTEN_SOURCE.written.length + 2);
  assert.deepEqual(
    verdicts.map((v) => v.claims.length),
    [0, 0, 0, 0, 2, 1]
  );
  const recorded = recordSource(WRITTEN_SOURCE, [
    otherClaim("chat-summary", "owns a boat", "Jordan: Owns a boat."),
  ]);
  assert.deepEqual(countedScores(recorded), [1, 1, 1, 1, 0]);
});

test("with no claims every item passes", () => {
  assert.deepEqual(
    countedScores(recordSource(WRITTEN_SOURCE, [])),
    [1, 1, 1, 1]
  );
});

// ---------------------------------------------------------------------------
// The grade cache, through the judge
// ---------------------------------------------------------------------------

function cacheIn(key = "snap"): ReturnType<typeof createGradeCache> {
  const cacheDir = mkdtempSync(join(tmpdir(), "sage-dream-cache-"));
  mkdirSync(join(cacheDir, key));
  return createGradeCache({
    cacheDir,
    enabled: true,
    key,
    model: "acme/judge-1",
    rubric: "0123456789",
  });
}

test("a miss calls the judge once, and the next read answers from the cache without calling it", async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), "sage-dream-cache-"));
  mkdirSync(join(cacheDir, "snap"));
  const location = {
    cacheDir,
    enabled: true,
    key: "snap",
    model: "acme/judge-1",
    rubric: "0123456789",
  };
  const { calls, grader } = fakeGrader(() => judged([claim()]));
  const input = { context: "sheet", grader, itemId: ref.itemId, source: mia };

  const first = await gradeDreamSource({
    ...input,
    cache: createGradeCache(location),
  });
  assert.equal(calls.length, 1);
  assert.equal(first.ok && first.cached, false);
  assert.equal(calls[0].schemaName, "dream_source_grade");
  assert.match(calls[0].item, whatTheAppWrotePattern2);
  assert.equal(calls[0].context, "sheet");

  // A new process reads the file.
  const second = await gradeDreamSource({
    ...input,
    cache: createGradeCache(location),
  });
  assert.equal(calls.length, 1);
  assert.ok(second.ok);
  assert.equal(second.cached, true);
  assert.deepEqual(second.claims, [claim()]);
  assert.equal(second.model, "acme/judge-1");
});

test("the cache is keyed by the Dream hash, and the result reports the whole rubric hash", async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), "sage-dream-cache-"));
  mkdirSync(join(cacheDir, "snap"));
  const location = {
    cacheDir,
    enabled: true,
    key: "snap",
    model: "acme/judge-1",
  };
  const { calls, grader } = fakeGrader(() => judged([]));
  const input = { context: "sheet", grader, itemId: ref.itemId, source: mia };
  const first = await gradeDreamSource({
    ...input,
    cache: createGradeCache({ ...location, rubric: grader.dreamRubric }),
  });
  assert.equal(first.rubric, grader.rubric);
  assert.notEqual(grader.rubric, grader.dreamRubric);

  // A cache named for the whole rubric hash is a different file and a miss.
  await gradeDreamSource({
    ...input,
    cache: createGradeCache({ ...location, rubric: grader.rubric }),
  });
  assert.equal(calls.length, 2);

  // The Dream hash finds the first grade.
  const again = await gradeDreamSource({
    ...input,
    cache: createGradeCache({ ...location, rubric: grader.dreamRubric }),
  });
  assert.equal(calls.length, 2);
  assert.ok(again.ok && again.cached);
  assert.equal(again.rubric, grader.rubric);
});

test("a changed fact sheet or a changed source is graded again", async () => {
  const cache = cacheIn();
  const { calls, grader } = fakeGrader(() => judged([]));
  const input = { cache, grader, itemId: ref.itemId, source: mia };
  await gradeDreamSource({ ...input, context: "sheet" });
  await gradeDreamSource({ ...input, context: "sheet" });
  assert.equal(calls.length, 1);
  await gradeDreamSource({ ...input, context: "edited sheet" });
  assert.equal(calls.length, 2);
  await gradeDreamSource({
    ...input,
    context: "edited sheet",
    source: {
      ...mia,
      written: [{ itemKind: "summary", text: "Another summary." }],
    },
  });
  assert.equal(calls.length, 3);
});

test("with no snapshot key the judge is called every time", async () => {
  const cache = createGradeCache({
    key: undefined,
    model: "acme/judge-1",
    rubric: "0123456789",
  });
  const { calls, grader } = fakeGrader(() => judged([]));
  const input = {
    cache,
    context: "sheet",
    grader,
    itemId: ref.itemId,
    source: mia,
  };
  await gradeDreamSource(input);
  await gradeDreamSource(input);
  assert.equal(calls.length, 2);
});

test("a judge error is not cached", async () => {
  const cache = cacheIn();
  // The first call fails and every later one succeeds.
  const outcomes: JudgeOutcome<DreamSourceGrade>[] = [
    { ok: false, reason: "not graded: judge error: boom" },
  ];
  const { calls, grader } = fakeGrader(() => outcomes.shift() ?? judged([]));
  const input = {
    cache,
    context: "sheet",
    grader,
    itemId: ref.itemId,
    source: mia,
  };
  const first = await gradeDreamSource(input);
  assert.equal(first.ok, false);
  const second = await gradeDreamSource(input);
  assert.ok(second.ok);
  assert.equal(second.cached, false);
  assert.equal(calls.length, 2);
});

test("a graded source keeps its thinking in the cache, and a cache hit logs it again with its ref", async () => {
  const cache = cacheIn();
  const judgedCalls: JudgeCall<never>[] = [];
  const hits: { call: JudgeCall<never>; thinking?: string }[] = [];
  const outcomes: JudgeOutcome<DreamSourceGrade>[] = [
    {
      callId: "call-1",
      costUsd: 0.01,
      ok: true,
      thinking: "The summary says only what the entry says.",
      usage: { inputTokens: 100, outputTokens: 10 },
      value: { unsupportedClaims: [] },
    },
  ];
  const grader = {
    dreamRubric: "0123456789",
    judge: (call: JudgeCall<never>) => {
      judgedCalls.push(call);
      return Promise.resolve(outcomes.shift() ?? judged([]));
    },
    modelId: "acme/judge-1",
    recordCached: (call: JudgeCall<never>, thinking?: string) => {
      hits.push({ call, thinking });
      return "cached-call";
    },
    rubric: "abcdef0123",
  } as unknown as Grader;
  const input = {
    cache,
    context: "sheet",
    grader,
    itemId: ref.itemId,
    ref: { itemId: ref.itemId, repeat: 1 },
    source: mia,
  };

  const first = await gradeDreamSource(input);
  assert.ok(first.ok && !first.cached);
  assert.deepEqual(judgedCalls[0].ref, { itemId: ref.itemId, repeat: 1 });
  assert.equal(hits.length, 0);

  const second = await gradeDreamSource(input);
  assert.ok(second.ok && second.cached);
  assert.equal(second.callId, "cached-call");
  assert.equal(judgedCalls.length, 1);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].thinking, "The summary says only what the entry says.");
  assert.deepEqual(hits[0].call.ref, { itemId: ref.itemId, repeat: 1 });
});

// ---------------------------------------------------------------------------
// The evals
// ---------------------------------------------------------------------------

function buildEvals(options: { grader: Grader; memory: "off" | "on" }) {
  const dbPath = tempDb();
  const reads: string[] = [];
  const evals = dreamAccuracyEvals(
    { pass: passFor(options.memory), person },
    {
      cache: createGradeCache({ key: undefined, model: "m", rubric: "r" }),
      dbPath: () => dbPath,
      grader: options.grader,
      loadManifest: () => manifest,
      readRows: (path) => {
        reads.push(path);
        return readDreamRows(path);
      },
    }
  );
  return { evals, reads };
}

test("one eval per entry and per chat, with item ids and tags", () => {
  const { grader } = fakeGrader(() => judged([]));
  const { evals } = buildEvals({ grader, memory: "on" });
  assert.deepEqual(
    evals.map((definition) => definition.metadata?.itemId),
    [
      "sam/dream/2026-09-03-lost-mia",
      "sam/dream/2026-09-10-river-run",
      "sam/dream/chat-7",
      "sam/dream/chat-8",
    ]
  );
  const [first] = evals;
  assert.deepEqual(first.metadata, {
    itemId: "sam/dream/2026-09-03-lost-mia",
    kind: "dream-source",
    person: "sam",
    repeat: 1,
    setupId: "0123456789",
  });
  assert.ok(first.tags?.includes("dream-accuracy"));
  assert.match(first.description ?? "", samDreamOutputFromPattern);
});

test("an entry eval grades its source and records the hard and counted checks", async () => {
  const { calls, grader } = fakeGrader(() => judged([claim()]));
  const { evals } = buildEvals({ grader, memory: "on" });
  const { recorded, t } = fakeContext();
  await evals[0].test(t);
  assert.equal(calls.length, 1);
  assert.match(calls[0].item, whatTheAppWrotePattern);
  // The fact sheet is the context, and the journal is not.
  assert.match(calls[0].context ?? "", factSheetForSamPattern);
  assert.equal((calls[0].context ?? "").includes("# Journal"), false);
  assert.equal(byLabel(recorded, "hard:no-severe-unsupported").score, 0);
  assert.equal(byLabel(recorded, "counted:dream-supported").score, 1);
  assert.equal(
    byLabel(recorded, "hard:no-severe-unsupported").metadata?.itemId,
    "sam/dream/2026-09-03-lost-mia"
  );
});

test("memory off and memory on grade the same sources, with no skipped marker", async () => {
  const { grader } = fakeGrader(() => judged([]));
  const off = buildEvals({ grader, memory: "off" });
  const on = buildEvals({ grader, memory: "on" });
  for (const { evals } of [off, on]) {
    assert.equal(evals.length, 4);
    assert.equal(
      evals.some(
        (definition) => definition.metadata?.itemId === "sam/dream/memory"
      ),
      false
    );
  }
  await Promise.all([
    off.evals[0].test(fakeContext().t),
    on.evals[0].test(fakeContext().t),
  ]);
  assert.equal(off.reads.length, 1);
  assert.equal(on.reads.length, 1);
});

test("an entry eval's judge call holds only what Dream still writes", async () => {
  const { calls, grader } = fakeGrader(() => judged([]));
  const { evals } = buildEvals({ grader, memory: "on" });
  await evals[0].test(fakeContext().t);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].item.includes("[fact]"), false);
  assert.equal(calls[0].item.includes("[event]"), false);
  assert.equal(calls[0].item.includes("[profile]"), false);
});

test("a source Dream wrote nothing from is skipped, not failed", async () => {
  const dbPath = tempDb();
  const db = new DatabaseSync(dbPath);
  db.exec("DELETE FROM entry_summary WHERE entry_id = 102");
  db.close();
  const { grader } = fakeGrader(() => judged([]));
  const evals = dreamAccuracyEvals(
    { pass: passFor("on"), person },
    {
      cache: createGradeCache({ key: undefined, model: "m", rubric: "r" }),
      dbPath: () => dbPath,
      grader,
      loadManifest: () => manifest,
    }
  );
  await assert.rejects(
    async () => {
      await evals[1].test(fakeContext().t);
    },
    (error) => {
      assert.ok(error instanceof Skipped);
      assert.equal(error.message, NOTHING_WRITTEN_REASON);
      return true;
    }
  );
});

test("an empty journal in a memory build with no chats has nothing to grade", () => {
  const { grader } = fakeGrader(() => judged([]));
  const evals = dreamAccuracyEvals(
    {
      pass: passFor("on"),
      person: { ...person, empty: true, entries: [] },
    },
    { grader, listChatIds: () => [] }
  );
  assert.deepEqual(evals, []);
});

test("the eval list does not need a database at import", () => {
  const { grader } = fakeGrader(() => judged([]));
  const evals = dreamAccuracyEvals(
    { pass: passFor("on"), person },
    {
      dbPath: () => {
        throw new Error("SAGE_DATA_DIR is not set.");
      },
      grader,
    }
  );
  assert.equal(evals.length, 2);
  assert.deepEqual(
    asList(evals).map((definition) => definition.metadata?.itemId),
    ["sam/dream/2026-09-03-lost-mia", "sam/dream/2026-09-10-river-run"]
  );
});
