import assert from "node:assert/strict";
import test from "node:test";

import type { RecallBody } from "../../agent/lib/recall.ts";
import type { LoadedEntry, LoadedPerson, Manifest } from "./dataset.ts";
import type { Grader, JudgeCall, JudgeOutcome } from "./grader.ts";
import {
  castSlugs,
  firstTurnRecallBody,
  gradeMemory,
  type MemoryEvalDeps,
  type MemoryGradeCache,
  memberFacts,
  memoryEvals,
  nameSlug,
  readRecallAnswer,
  recallSkipsSources,
  topicsOutsideCast,
  writerFacts,
} from "./memory-eval.ts";
import type { MemoryLine, MemoryStore, MemoryTopic } from "./memory-store.ts";
import type { ScoreHost } from "./record.ts";
import { parsePersonCase } from "./schema.ts";
import { type PassSetup, readPassSetup } from "./setup.ts";

const staleNotePattern =
  /1\. I teach fourth grade\.\n {3}Out of date \(no longer true\): I teach third grade\./u;
const relationPattern = /Who this is to the author: former best friend/u;
const notePattern = /Note: Mia moved away in the spring\./u;
const sixWordsPattern = /6 or more words/u;
const recallFailedPattern = /Recall failed: Sage is not running/u;

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function journalEntry(index: number, title: string, body: string): LoadedEntry {
  const date = `2026-09-0${index}`;
  const stem = `${date}-${title.toLowerCase().replaceAll(" ", "-")}`;
  return {
    body,
    date,
    fileName: `${stem}.md`,
    index,
    stem,
    title,
    wordCount: body.split(" ").length,
  };
}

const ENTRIES = [
  journalEntry(1, "Coffee", "Coffee with Mia by the river."),
  journalEntry(2, "Call", "Mia called about the move."),
  journalEntry(3, "Packing", "Helped Mia pack boxes all day."),
  journalEntry(4, "Walk", "Walked Biscuit with Theo."),
];

const person: LoadedPerson = {
  chats: [],
  dir: "/nowhere",
  empty: false,
  entries: ENTRIES,
  id: "sam",
  personCase: parsePersonCase({
    about: "A made-up author.",
    cast: [
      {
        name: "Mia",
        note: "Mia moved away in the spring.",
        relation: "former best friend",
      },
      { name: "Theo", relation: "neighbor" },
    ],
    chat: [
      {
        needs: [2],
        question: "What did Mia call me about a while back?",
        reference: "The move.",
      },
      { question: "How is Mia?", reference: "Busy with the move." },
      { needs: [4], question: "Who walked with me?", reference: "Theo." },
    ],
    facts: [
      {
        reference: "I teach fourth grade.",
        stale: "I teach third grade.",
        subject: "user",
      },
      { reference: "I live near the river.", subject: "User" },
      { reference: "Mia is moving to Lisbon.", subject: "Mia" },
      { reference: "Mia works nights at the bakery.", subject: "Mia" },
    ],
    id: "sam",
    openers: [
      {
        expect: "venting",
        id: "missing-mia",
        message: "I keep thinking about how things went with Mia lately.",
        needs: [1],
      },
      { expect: "venting", id: "rough-day", message: "Rough day today." },
    ],
  }),
};

const manifest: Manifest = {
  cases: { sam: { journalIds: [101, 102, 103, 104] } },
};

function line(id: number, text: string, date = "2026-09-02"): MemoryLine {
  return { date, id, origin: "dream", pinned: false, text };
}

function topic(fields: Partial<MemoryTopic> & { id: number }): MemoryTopic {
  return {
    hidden: false,
    kind: "person",
    lines: [],
    name: "",
    origin: "dream",
    others: [],
    pinned: false,
    sources: 0,
    ...fields,
  };
}

function storeWith(overrides: Partial<MemoryStore> = {}): MemoryStore {
  return {
    about: [line(20, "I teach fourth grade."), line(21, "I was tired today.")],
    topics: [
      topic({
        id: 1,
        lines: [
          line(1, "Mia and I had coffee by the river."),
          line(2, "Biscuit chewed my shoe."),
        ],
        name: "Mia",
        sources: 3,
      }),
      topic({ id: 2, name: "Theo", sources: 1 }),
      topic({
        id: 3,
        kind: "pet",
        lines: [line(3, "Biscuit loves the river.")],
        name: "Biscuit",
        sources: 2,
      }),
      topic({ id: 4, kind: "other", name: "Tuesday", sources: 1 }),
      topic({ hidden: true, id: 5, name: "Hidden", sources: 4 }),
    ],
    ...overrides,
  };
}

interface Recorded {
  label?: string;
  message?: string;
  metadata?: Record<string, unknown>;
  score?: number;
}

class Skipped extends Error {}

/** A stand-in for eve's context with `score` and a `skip` that throws. */
function fakeContext() {
  const recorded: Recorded[] = [];
  const t = {
    score(evaluation: unknown) {
      const input = evaluation as Recorded;
      const entry: Recorded = {
        message: input.message,
        metadata: input.metadata,
        score: input.score,
      };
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
    skip(reason: string): never {
      throw new Skipped(reason);
    },
  };
  return { recorded, t: t as unknown as ScoreHost & never };
}

type Answer = (call: JudgeCall<never>) => JudgeOutcome<unknown>;

function judged(value: unknown): JudgeOutcome<unknown> {
  return {
    callId: "call-1",
    costUsd: 0.01,
    ok: true,
    usage: { inputTokens: 100, outputTokens: 10 },
    value,
  };
}

/** Clean answers for every kind of memory call. */
const cleanAnswer: Answer = (call) => {
  if (call.schemaName === "about_you_grade") {
    return judged({
      facts: [
        { fact: 1, line: 1 },
        { fact: 2, line: null },
      ],
      notLasting: [{ line: 2, reason: "A mood on one day." }],
    });
  }
  if (call.schemaName === "topic_page_grade") {
    return judged({
      facts: [
        { fact: 1, line: null },
        { fact: 2, line: 7 },
      ],
      offTopic: [{ line: 2, reason: "It is about Biscuit." }],
    });
  }
  return judged({
    topics: [
      { label: "pet", reason: "", topic: 1 },
      { label: "noise", reason: "A day of the week.", topic: 2 },
    ],
  });
};

function fakeGrader(answer: Answer = cleanAnswer) {
  const calls: JudgeCall<never>[] = [];
  const cached: JudgeCall<never>[] = [];
  const grader = {
    dreamRubric: "0123456789",
    judge: (call: JudgeCall<never>) => {
      calls.push(call);
      return Promise.resolve(answer(call));
    },
    memoryRubric: "fedcba9876",
    modelId: "acme/judge-1",
    recordCached: (call: JudgeCall<never>) => {
      cached.push(call);
      return "cached-call";
    },
    rubric: "abcdef0123",
  } as unknown as Grader;
  return { cached, calls, grader };
}

/** A cache in memory, the way the real one behaves with a snapshot key. */
function memoryCache(): MemoryGradeCache {
  const rows = new Map<string, Parameters<MemoryGradeCache["put"]>[0]>();
  return {
    get(itemId, inputHash) {
      const row = rows.get(itemId);
      return row?.inputHash === inputHash ? row : undefined;
    },
    path: "/memory",
    put(row) {
      rows.set(row.itemId, row);
    },
  };
}

function passFor(memory: "off" | "on"): PassSetup {
  const bare = readPassSetup({});
  return { ...bare, setup: { ...bare.setup, memory }, setupId: "0123456789" };
}

/** What recall answers: Mia's page and entry-102 when a message names Mia. */
function recallFor(body: RecallBody): unknown {
  const namesMia = body.latest.includes("Mia");
  return {
    about: null,
    keywordOnly: false,
    sources: namesMia
      ? [{ date: "2026-09-02", id: "entry-102", text: "", title: "Call" }]
      : [],
    topics: namesMia
      ? [{ id: 1, kind: "person", name: "Mia", pageText: "written ..." }]
      : [],
  };
}

function build(
  options: {
    answer?: Answer;
    deps?: MemoryEvalDeps;
    memory?: "off" | "on";
    store?: MemoryStore;
    who?: LoadedPerson;
  } = {}
) {
  const fake = fakeGrader(options.answer);
  const reads: string[] = [];
  const bodies: RecallBody[] = [];
  const evals = memoryEvals(
    { pass: passFor(options.memory ?? "on"), person: options.who ?? person },
    {
      cache: memoryCache(),
      dbPath: () => "/tmp/app.db",
      env: { SAGE_TODAY: "2026-11-15" },
      grader: fake.grader,
      loadManifest: () => manifest,
      readStore: (path) => {
        reads.push(path);
        return options.store ?? storeWith();
      },
      recall: (body) => {
        bodies.push(body);
        return Promise.resolve(recallFor(body));
      },
      ...options.deps,
    }
  );
  return { ...fake, bodies, evals, reads };
}

async function run(
  evals: ReturnType<typeof memoryEvals>,
  itemId: string
): Promise<{ recorded: Recorded[]; skipped?: string }> {
  const found = evals.find(
    (definition) => definition.metadata?.itemId === itemId
  );
  assert.ok(found, `No eval for ${itemId}.`);
  const { recorded, t } = fakeContext();
  try {
    await found.test(t);
  } catch (error) {
    if (error instanceof Skipped) {
      return { recorded, skipped: error.message };
    }
    throw error;
  }
  return { recorded };
}

function checks(recorded: Recorded[], checkId: string): Recorded[] {
  return recorded.filter((entry) => entry.metadata?.checkId === checkId);
}

function only(recorded: Recorded[], checkId: string): Recorded {
  const found = checks(recorded, checkId);
  assert.equal(found.length, 1, `Expected one ${checkId}.`);
  return found[0];
}

// ---------------------------------------------------------------------------
// The answer keys and names
// ---------------------------------------------------------------------------

test("nameSlug and castSlugs make plain, unique id parts", () => {
  assert.equal(nameSlug("Zoë O’Neil"), "zoe-o-neil");
  assert.deepEqual(
    castSlugs([{ name: "Mia" }, { name: "MIA" }, { name: "!!" }]),
    ["mia", "mia-2", "member-3"]
  );
});

test("writerFacts and memberFacts split the facts by subject, and a note is not a fact", () => {
  const { facts } = person.personCase;
  assert.deepEqual(writerFacts(facts), [
    { reference: "I teach fourth grade.", stale: "I teach third grade." },
    { reference: "I live near the river." },
  ]);
  assert.deepEqual(memberFacts(facts, person.personCase.cast[0]), [
    { reference: "Mia is moving to Lisbon." },
    { reference: "Mia works nights at the bakery." },
  ]);
  assert.deepEqual(memberFacts(facts, person.personCase.cast[1]), []);
});

test("topicsOutsideCast leaves out the cast, by name or other name, and hidden topics", () => {
  const store = storeWith();
  store.topics.push(topic({ id: 6, name: "Mimi", others: ["Theo"] }));
  assert.deepEqual(
    topicsOutsideCast(store.topics, person.personCase.cast).map((t) => t.name),
    ["Biscuit", "Tuesday"]
  );
});

test("readRecallAnswer reads ids and topics, and drops what is not in the shape", () => {
  assert.deepEqual(
    readRecallAnswer({
      keywordOnly: true,
      sources: [{ id: "entry-3" }, { id: 4 }, null],
      topics: [
        { id: 2, name: "Mia" },
        { id: "x", name: "Theo" },
      ],
    }),
    {
      keywordOnly: true,
      sources: ["entry-3"],
      topics: [{ id: 2, name: "Mia" }],
    }
  );
  assert.deepEqual(readRecallAnswer("nope"), {
    keywordOnly: false,
    sources: [],
    topics: [],
  });
});

test("firstTurnRecallBody is what Chat sends on a new chat's first turn", () => {
  assert.deepEqual(
    firstTurnRecallBody(
      "What did Mia call me about a while back?",
      "2026-11-15"
    ),
    {
      known: [],
      latest: "What did Mia call me about a while back?",
      texts: ["What did Mia call me about a while back?"],
      wantAbout: true,
    }
  );
  // A time in the message narrows the sources, as it does in Chat.
  const dated = firstTurnRecallBody(
    "What did I write about Mia last week?",
    "2026-11-15"
  );
  assert.equal(typeof dated?.from, "string");
  assert.equal(typeof dated?.chatFrom, "string");
  assert.equal(firstTurnRecallBody("   ", "2026-11-15"), null);
});

test("recallSkipsSources follows the 6-word rule, unless the message names a topic", () => {
  const { topics } = storeWith();
  assert.equal(recallSkipsSources(topics, "Who walked with me?"), true);
  assert.equal(recallSkipsSources(topics, "How is Mia?"), false);
  assert.equal(
    recallSkipsSources(topics, "one two three four five six"),
    false
  );
  // A hidden topic does not count.
  assert.equal(recallSkipsSources(topics, "How is Hidden?"), true);
});

// ---------------------------------------------------------------------------
// Which evals
// ---------------------------------------------------------------------------

test("memory off and an empty journal get no evals", () => {
  assert.deepEqual(build({ memory: "off" }).evals, []);
  assert.deepEqual(build({ who: { ...person, empty: true } }).evals, []);
});

test("one eval per item, with ids, kinds, and tags, and nothing read at import", () => {
  const { evals, reads } = build();
  assert.deepEqual(
    evals.map((definition) => [
      definition.metadata?.itemId,
      definition.metadata?.kind,
    ]),
    [
      ["sam/cast-name/mia", "cast-name"],
      ["sam/cast-name/theo", "cast-name"],
      ["sam/topic-page/mia", "topic-page"],
      ["sam/topic-page/theo", "topic-page"],
      ["sam/about-you/1", "about-you"],
      ["sam/other-topics/1", "other-topics"],
      ["sam/recall/chat-1", "recall"],
      ["sam/recall/chat-2", "recall"],
      ["sam/recall/chat-3", "recall"],
      // Only openers that list needs.
      ["sam/recall/opener-missing-mia", "recall"],
    ]
  );
  assert.ok(evals[0].tags?.includes("memory"));
  assert.equal(evals[0].metadata?.setupId, "0123456789");
  assert.deepEqual(reads, []);
});

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

test("cast-has-page passes for a member named in 3 entries with a page", async () => {
  const { evals, reads } = build();
  const { recorded } = await run(evals, "sam/cast-name/mia");
  const check = only(recorded, "cast-has-page");
  assert.equal(check.label, "memory:cast-has-page");
  assert.equal(check.score, 1);
  assert.equal(check.metadata?.namedEntries, 3);
  assert.deepEqual(reads, ["/tmp/app.db"]);
});

test("cast-has-page fails without a topic or a page, and skips a member named less", async () => {
  const noPage = storeWith({
    topics: [topic({ id: 1, name: "Mia", sources: 2 })],
  });
  const { recorded } = await run(
    build({ store: noPage }).evals,
    "sam/cast-name/mia"
  );
  assert.equal(only(recorded, "cast-has-page").score, 0);
  assert.equal(
    only(recorded, "cast-has-page").message,
    "Mia has 2 sources and no page."
  );

  const none = storeWith({ topics: [] });
  const missing = await run(build({ store: none }).evals, "sam/cast-name/mia");
  assert.equal(
    only(missing.recorded, "cast-has-page").message,
    "Dream made no topic for Mia, who is named in 3 entries."
  );

  const theo = await run(build().evals, "sam/cast-name/theo");
  assert.equal(
    only(theo.recorded, "cast-has-page").metadata?.notApplicable,
    true
  );
});

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

test("a page records each line and each fact from one judge call", async () => {
  const { calls, evals } = build();
  const { recorded } = await run(evals, "sam/topic-page/mia");
  assert.equal(calls.length, 1);
  assert.match(calls[0].item, relationPattern);
  assert.match(calls[0].item, notePattern);
  assert.deepEqual(calls[0].ref, { itemId: "sam/topic-page/mia", repeat: 1 });
  assert.deepEqual(
    checks(recorded, "page-line-on-topic").map((entry) => [
      entry.score,
      entry.message,
    ]),
    [
      [1, undefined],
      [0, "It is about Biscuit."],
    ]
  );
  const facts = checks(recorded, "page-covers-fact");
  assert.equal(facts.length, 2);
  // Fact 1 has no line. Fact 2 names line 7, which the page does not have.
  assert.equal(facts[0].score, 0);
  assert.equal(facts[1].metadata?.notGraded, true);
  assert.equal(facts[0].label, "memory:page-covers-fact");
});

test("a page with no lines fails its facts with no call, and no page skips", async () => {
  const bare = storeWith({
    topics: [topic({ id: 1, name: "Mia", pinned: true })],
  });
  const { calls, evals } = build({ store: bare });
  const { recorded } = await run(evals, "sam/topic-page/mia");
  assert.equal(calls.length, 0);
  assert.deepEqual(
    checks(recorded, "page-covers-fact").map((entry) => entry.score),
    [0, 0]
  );
  const theo = await run(build().evals, "sam/topic-page/theo");
  assert.equal(theo.skipped, "Dream has no page for Theo.");
});

// ---------------------------------------------------------------------------
// About you
// ---------------------------------------------------------------------------

test("About you records each suggestion and each fact about the writer", async () => {
  const { calls, evals } = build();
  const { recorded } = await run(evals, "sam/about-you/1");
  assert.equal(calls.length, 1);
  assert.match(calls[0].item, staleNotePattern);
  assert.deepEqual(
    checks(recorded, "about-lasting").map((entry) => [
      entry.score,
      entry.metadata?.evidence,
    ]),
    [
      [1, "I teach fourth grade."],
      [0, "I was tired today."],
    ]
  );
  assert.deepEqual(
    checks(recorded, "about-covers-fact").map((entry) => [
      entry.score,
      entry.metadata?.fact,
    ]),
    [
      [1, "I teach fourth grade."],
      [0, "I live near the river."],
    ]
  );
});

test("no suggestions fails each writer fact with no call", async () => {
  const { calls, evals } = build({ store: storeWith({ about: [] }) });
  const { recorded } = await run(evals, "sam/about-you/1");
  assert.equal(calls.length, 0);
  assert.deepEqual(
    checks(recorded, "about-covers-fact").map((entry) => entry.message),
    [
      "Dream made no About you suggestions.",
      "Dream made no About you suggestions.",
    ]
  );
});

test("a judge failure leaves every check of the item not graded", async () => {
  const { evals } = build({
    answer: () => ({ ok: false, reason: "The judge timed out." }),
  });
  const { recorded } = await run(evals, "sam/about-you/1");
  assert.equal(recorded.length, 4);
  for (const entry of recorded) {
    assert.equal(entry.metadata?.notGraded, true);
    assert.equal(entry.message, "The judge timed out.");
  }
});

test("a cached grade is used, and logged, instead of a second call", async () => {
  const fake = fakeGrader();
  const cache = memoryCache();
  const call = {
    context: "sheet",
    expectedOutputTokens: 10,
    instructions: "rubric",
    item: "item",
    label: "memory sam/about-you/1",
    schema: (await import("./schema.ts")).aboutYouGradeSchema,
    schemaName: "about_you_grade",
  };
  const first = await gradeMemory({
    cache,
    call,
    grader: fake.grader,
    itemId: "sam/about-you/1",
  });
  const second = await gradeMemory({
    cache,
    call,
    grader: fake.grader,
    itemId: "sam/about-you/1",
  });
  assert.ok(first.ok && !first.cached);
  assert.ok(second.ok && second.cached);
  assert.equal(second.callId, "cached-call");
  assert.deepEqual(second.value, first.value);
  assert.equal(fake.calls.length, 1);
  assert.equal(fake.cached.length, 1);
  // A changed input is a miss.
  await gradeMemory({
    cache,
    call: { ...call, item: "other item" },
    grader: fake.grader,
    itemId: "sam/about-you/1",
  });
  assert.equal(fake.calls.length, 2);
});

// ---------------------------------------------------------------------------
// Topics outside the cast
// ---------------------------------------------------------------------------

test("a topic outside the cast that the judge calls noise fails", async () => {
  const { calls, evals } = build();
  const { recorded } = await run(evals, "sam/other-topics/1");
  assert.equal(calls.length, 1);
  assert.deepEqual(
    checks(recorded, "topic-not-noise").map((entry) => [
      entry.score,
      entry.metadata?.label,
      entry.message,
    ]),
    [
      [1, "pet", undefined],
      [0, "noise", "A day of the week."],
    ]
  );
});

// ---------------------------------------------------------------------------
// Recall
// ---------------------------------------------------------------------------

test("recall finds the needed entry and the page of the member the message names", async () => {
  const { bodies, evals } = build();
  const { recorded } = await run(evals, "sam/recall/chat-1");
  assert.equal(bodies.length, 1);
  assert.deepEqual(bodies[0].known, []);
  assert.equal(bodies[0].wantAbout, true);
  const found = only(recorded, "recall-finds-needed");
  assert.equal(found.label, "counted:recall-finds-needed");
  assert.equal(found.score, 1);
  assert.deepEqual(found.metadata?.found, ["entry-102"]);
  const page = only(recorded, "recall-gets-page");
  assert.equal(page.score, 1);
  assert.deepEqual(page.metadata?.pages, ["Mia"]);
});

test("a short message that names no topic fails under the 6-word rule", async () => {
  const { recorded } = await run(build().evals, "sam/recall/chat-3");
  const found = only(recorded, "recall-finds-needed");
  assert.equal(found.score, 0);
  assert.equal(found.metadata?.skipped, true);
  assert.match(found.message ?? "", sixWordsPattern);
  assert.equal(
    only(recorded, "recall-gets-page").metadata?.notApplicable,
    true
  );
});

test("a message with no needs skips recall-finds-needed but still checks the page", async () => {
  const { recorded } = await run(build().evals, "sam/recall/chat-2");
  assert.equal(
    only(recorded, "recall-finds-needed").metadata?.notApplicable,
    true
  );
  assert.equal(only(recorded, "recall-gets-page").score, 1);
});

test("a missed entry and a missed page fail, and say what was missed", async () => {
  const { recorded } = await run(
    build({
      deps: {
        recall: () =>
          Promise.resolve({ keywordOnly: false, sources: [], topics: [] }),
      },
    }).evals,
    "sam/recall/opener-missing-mia"
  );
  const found = only(recorded, "recall-finds-needed");
  assert.equal(found.score, 0);
  assert.equal(
    found.message,
    "Recall returned 0 of the 1 needed source. Missed: entry-101 (2026-09-01-coffee)."
  );
  assert.equal(
    only(recorded, "recall-gets-page").message,
    "Recall left out the page for Mia."
  );
});

test("a message Sage could not embed, or a failed recall, is not graded", async () => {
  const keywordOnly = await run(
    build({
      deps: {
        recall: () =>
          Promise.resolve({ keywordOnly: true, sources: [], topics: [] }),
      },
    }).evals,
    "sam/recall/chat-1"
  );
  assert.equal(
    only(keywordOnly.recorded, "recall-finds-needed").metadata?.notGraded,
    true
  );
  const failed = await run(
    build({
      deps: { recall: () => Promise.reject(new Error("Sage is not running.")) },
    }).evals,
    "sam/recall/chat-1"
  );
  assert.equal(failed.recorded.length, 2);
  for (const entry of failed.recorded) {
    assert.equal(entry.metadata?.notGraded, true);
    assert.match(entry.message ?? "", recallFailedPattern);
  }
});

test("needs the manifest cannot place are not graded", async () => {
  const { recorded } = await run(
    build({ deps: { loadManifest: () => ({ cases: {} }) } }).evals,
    "sam/recall/chat-1"
  );
  assert.equal(only(recorded, "recall-finds-needed").metadata?.notGraded, true);
});

test("when more are needed than recall returns, 3 is enough", async () => {
  const many: LoadedPerson = {
    ...person,
    personCase: {
      ...person.personCase,
      chat: [
        {
          expectTool: false,
          expectWhen: false,
          needs: [1, 2, 3, 4],
          question: "Tell me everything about the move and the river walks.",
          reference: "A lot.",
        },
      ],
    },
  };
  const { recorded } = await run(
    build({
      deps: {
        recall: () =>
          Promise.resolve({
            keywordOnly: false,
            sources: [
              { id: "entry-101" },
              { id: "entry-102" },
              { id: "entry-104" },
            ],
            topics: [],
          }),
      },
      who: many,
    }).evals,
    "sam/recall/chat-1"
  );
  assert.equal(only(recorded, "recall-finds-needed").score, 1);
});
