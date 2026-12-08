import assert from "node:assert/strict";
import test from "node:test";

import {
  aboutYouId,
  heldSessions,
  maxHeldSessions,
  type RecallDeps,
  type RecallTurnContext,
  recallForTurn,
  recallRecords,
  recallRequestBody,
  topicHits,
} from "../agent/lib/recall.ts";

const today = "2026-10-25";

function held(ids: string[] = [], aboutDone = false) {
  return { aboutDone, ids: new Set(ids) };
}

const answer = {
  about: "written 2026-03-10: I like tea. (in 2 sources)",
  keywordOnly: false,
  sources: [
    {
      date: "2026-10-03",
      id: "entry-31",
      text: "Lunch with Priya, who is moving to Austin.",
      title: "Lunch",
    },
    {
      date: "2026-10-05",
      id: "chat-4",
      text: "They talked about the move.",
      title: "The move",
    },
  ],
  topics: [
    {
      id: 7,
      kind: "person",
      name: "Priya",
      pageText: "written 2026-10-03: Priya is moving to Austin. (in 3 sources)",
    },
  ],
};

test("the first turn of a session asks for About you and sends nothing it holds", () => {
  const body = recallRequestBody({
    chatId: null,
    held: held(),
    input: { latest: "How is Priya?", texts: ["How is Priya?"] },
    today,
  });
  assert.deepEqual(body, {
    known: [],
    latest: "How is Priya?",
    texts: ["How is Priya?"],
    wantAbout: true,
  });
});

test("the request names the chat to leave out, the ids held, and drops wantAbout once About you came", () => {
  const body = recallRequestBody({
    chatId: 12,
    held: held(["about-you", "topic-7", "entry-31"], true),
    input: { latest: "ok", texts: ["I saw Priya", "ok"] },
    today,
  });
  assert.equal(body.excludeChat, 12);
  assert.deepEqual(body.known, ["about-you", "topic-7", "entry-31"]);
  assert.equal(body.wantAbout, false);
  assert.deepEqual(body.texts, ["I saw Priya", "ok"]);
  assert.equal(body.from, undefined);
  assert.equal(body.chatFrom, undefined);
});

test("a time in the newest message becomes days for entries and instants for chats", () => {
  const body = recallRequestBody({
    chatId: null,
    held: held(),
    input: {
      latest: "What did I say about Priya last week?",
      texts: ["What did I say about Priya last week?"],
    },
    today,
  });
  // Today is Sunday 2026-10-25, so last week is 2026-10-12 to 2026-10-18.
  assert.equal(body.from, "2026-10-12");
  assert.equal(body.to, "2026-10-18");
  const from = new Date(2026, 9, 12).toISOString();
  const to = new Date(2026, 9, 19).toISOString();
  assert.equal(body.chatFrom, from);
  assert.equal(body.chatTo, to);
  // A time in an earlier message does not count.
  const earlier = recallRequestBody({
    chatId: null,
    held: held(),
    input: {
      latest: "what about her?",
      texts: ["last week I saw Priya", "what about her?"],
    },
    today,
  });
  assert.equal(earlier.from, undefined);
});

test("each part of the answer becomes a record with a stable id and a label", () => {
  const records = recallRecords(answer, held());
  assert.deepEqual(records, [
    {
      content:
        'About you, what the user chose to tell Sage ("I" means the user):\nwritten 2026-03-10: I like tea. (in 2 sources)',
      id: "about-you",
    },
    {
      content:
        'Page for Priya, the user\'s own sentences from their journal ("I" means the user):\nwritten 2026-10-03: Priya is moving to Austin. (in 3 sources)',
      id: "topic-7",
    },
    {
      content:
        "Journal entry entry-31, 2026-10-03, Lunch (not the whole entry, so open it with get_journal_entry before you quote it or rely on a detail): Lunch with Priya, who is moving to Austin.",
      id: "entry-31",
    },
    {
      content:
        "Earlier chat chat-4, The move (not the whole chat, so open it with get_chat before you quote it or rely on a detail): They talked about the move.",
      id: "chat-4",
    },
  ]);
});

test("a record with no title, date, or text still reads", () => {
  const records = recallRecords(
    {
      sources: [
        { date: "2026-10-03", id: "entry-1", text: "", title: "" },
        { date: "", id: "entry-2", text: "A summary.", title: "Walk" },
        { id: "chat-3", text: "Talked.", title: "" },
      ],
    },
    held()
  );
  assert.deepEqual(
    records.map((record) => record.content),
    [
      "Journal entry entry-1, 2026-10-03",
      "Journal entry entry-2, Walk (not the whole entry, so open it with get_journal_entry before you quote it or rely on a detail): A summary.",
      "Earlier chat chat-3 (not the whole chat, so open it with get_chat before you quote it or rely on a detail): Talked.",
    ]
  );
});

test("the session holds what it was given, and the next answer leaves it out", () => {
  const session = held();
  const first = recallRecords(answer, session);
  assert.equal(first.length, 4);
  assert.equal(session.aboutDone, true);
  assert.deepEqual([...session.ids].sort(), [
    "about-you",
    "chat-4",
    "entry-31",
    "topic-7",
  ]);
  // The same answer again has nothing new, so there is nothing to return.
  assert.deepEqual(recallRecords(answer, session), []);
  // A new source comes through, and an old one does not.
  const next = recallRecords(
    {
      sources: [
        { date: "2026-10-03", id: "entry-31", text: "x", title: "Lunch" },
        { date: "2026-09-01", id: "entry-9", text: "Sam moved.", title: "Sam" },
      ],
    },
    session
  );
  assert.deepEqual(
    next.map((record) => record.id),
    ["entry-9"]
  );
});

test("About you is returned once, and an empty page does not mark it done", () => {
  const session = held();
  assert.deepEqual(
    recallRecords({ about: null, sources: [], topics: [] }, session),
    []
  );
  assert.equal(session.aboutDone, false);
  assert.deepEqual(recallRecords({ about: "   " }, session), []);
  assert.equal(session.aboutDone, false);
  assert.equal(session.ids.has(aboutYouId), false);
  assert.equal(recallRecords({ about: "A page." }, session).length, 1);
  assert.equal(session.aboutDone, true);
  assert.deepEqual(
    recallRecords({ about: "A page that changed." }, session),
    []
  );
});

test("an answer that is not one, and items that are malformed, add nothing and change nothing", () => {
  const session = held();
  for (const payload of [
    null,
    undefined,
    "text",
    3,
    [],
    {},
    { sources: 4, topics: "x" },
  ]) {
    assert.deepEqual(recallRecords(payload, session), []);
  }
  const records = recallRecords(
    {
      sources: [
        null,
        "entry-1",
        { id: 12, text: "x" },
        { id: "note-3", text: "x" },
        { id: "entry-0", text: "x" },
        { id: "entry-4", text: "Good.", title: "T" },
        { id: "entry-4", text: "Same id twice.", title: "T" },
      ],
      topics: [
        { id: "7", name: "Priya", pageText: "A page." },
        { id: 0, name: "Priya", pageText: "A page." },
        { id: 8, name: "", pageText: "A page." },
        { id: 9, name: "Sam", pageText: "  " },
      ],
    },
    session
  );
  assert.deepEqual(
    records.map((record) => record.id),
    ["entry-4"]
  );
  assert.deepEqual([...session.ids], ["entry-4"]);
});

test("a session map holds at most its limit and drops the one used least recently", () => {
  assert.equal(maxHeldSessions, 64);
  const sessions = heldSessions(3);
  sessions.get("a").ids.add("entry-1");
  sessions.get("b").ids.add("entry-2");
  sessions.get("c").ids.add("entry-3");
  // Using "a" again makes "b" the one used least recently.
  assert.equal(sessions.get("a").ids.has("entry-1"), true);
  sessions.get("d").ids.add("entry-4");
  assert.equal(sessions.size(), 3);
  assert.equal(sessions.get("a").ids.has("entry-1"), true);
  assert.equal(sessions.get("c").ids.has("entry-3"), true);
  // "b" was dropped, so it starts again with nothing and takes a place.
  assert.equal(sessions.get("b").ids.size, 0);
  assert.equal(sessions.size(), 3);

  const many = heldSessions();
  for (let index = 0; index < 100; index += 1) {
    many.get(`session-${index}`).ids.add("entry-1");
  }
  assert.equal(many.size(), maxHeldSessions);
  assert.equal(many.get("session-99").ids.size, 1);
  assert.equal(many.get("session-0").ids.size, 0);
});

test("a session's record is its own", () => {
  const sessions = heldSessions();
  sessions.get("one").aboutDone = true;
  assert.equal(sessions.get("two").aboutDone, false);
  assert.equal(sessions.get("one").aboutDone, true);
});

test("the search tool answers with one hit for each topic, with its id, name, and page", () => {
  assert.deepEqual(
    topicHits({
      belowCutoff: 1,
      keywordOnly: false,
      results: [
        {
          kind: "person",
          name: "Priya",
          pageText: "A page.",
          score: 1,
          topicId: 7,
        },
        { kind: "pet", name: "Biscuit", pageText: "", score: 0.6, topicId: 12 },
        { name: "No id", pageText: "x" },
        null,
        { name: 3, pageText: "x", topicId: 4 },
      ],
    }),
    [
      { kind: "topic", name: "Priya", page: "A page.", topic: "topic-7" },
      { kind: "topic", name: "Biscuit", page: "", topic: "topic-12" },
    ]
  );
  for (const payload of [null, undefined, "x", {}, { results: "x" }, []]) {
    assert.deepEqual(topicHits(payload), []);
  }
});

// Each turn gets its own operation id, as eve gives each turn's recall one.
let operations = 0;

// A turn as eve hands it to a recall: the conversation, the operation id, and a
// session that carries the chat the Chat screen named.
function turn(
  latest: string,
  options: { chatId?: string; operationId?: string; session?: string } = {}
): RecallTurnContext {
  const messages = [{ content: latest, role: "user" }];
  operations += 1;
  return {
    messages,
    operationId: options.operationId ?? `operation-${operations}`,
    session: {
      auth: {
        current:
          options.chatId === undefined
            ? null
            : { attributes: { chatId: options.chatId } },
      },
      id: options.session ?? "session-1",
    },
    turn: { input: messages },
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

// Deps that answer every request with `reply`, and keep the bodies sent.
function deps(
  reply: () => Response | Promise<Response>,
  options: { enabled?: boolean } = {}
): RecallDeps & { sent: Record<string, unknown>[] } {
  const sent: Record<string, unknown>[] = [];
  return {
    enabled: () => Promise.resolve(options.enabled ?? true),
    fetchRecall: (body) => {
      sent.push(JSON.parse(body));
      return Promise.resolve(reply());
    },
    held: heldSessions(),
    sent,
    today: () => today,
  };
}

test("a turn recalls the records for what Sage answered and sends what it needs", async () => {
  const run = deps(() => json(answer));
  const result = await recallForTurn(
    turn("How is Priya doing these days?", { chatId: "12" }),
    run
  );
  assert.deepEqual(
    result?.messages.map((record) => record.id),
    ["about-you", "topic-7", "entry-31", "chat-4"]
  );
  assert.equal(run.sent.length, 1);
  assert.deepEqual(run.sent[0], {
    excludeChat: 12,
    known: [],
    latest: "How is Priya doing these days?",
    texts: ["How is Priya doing these days?"],
    wantAbout: true,
  });
});

test("the next turn of a session sends what it holds, and an answer with nothing new recalls nothing", async () => {
  const run = deps(() => json(answer));
  await recallForTurn(turn("How is Priya doing these days?"), run);
  // The same answer again: every record is held already.
  const again = await recallForTurn(turn("And what about the move?"), run);
  assert.equal(again, null);
  assert.deepEqual(run.sent[1]?.known, [
    "about-you",
    "topic-7",
    "entry-31",
    "chat-4",
  ]);
  assert.equal(run.sent[1]?.wantAbout, false);
  // Another session holds nothing of the first one's.
  const other = await recallForTurn(
    turn("How is Priya doing these days?", { session: "session-2" }),
    run
  );
  assert.equal(other?.messages.length, 4);
});

test("a turn's recall run again with the same operation id gives the same records", async () => {
  // eve runs a recall again with the same operation id when a step that was
  // interrupted before eve saved it retries, and drops the first run's records.
  const run = deps(() => json(answer));
  const first = await recallForTurn(
    turn("How is Priya doing these days?", { operationId: "turn-1" }),
    run
  );
  const replay = await recallForTurn(
    turn("How is Priya doing these days?", { operationId: "turn-1" }),
    run
  );
  assert.equal(first?.messages.length, 4);
  assert.deepEqual(replay, first);
  // The replay needs no new request.
  assert.equal(run.sent.length, 1);
  // The next turn still leaves out what the session holds.
  const next = await recallForTurn(
    turn("And what about the move?", { operationId: "turn-2" }),
    run
  );
  assert.equal(next, null);
  // A turn that answered nothing new replays as nothing.
  assert.equal(
    await recallForTurn(
      turn("And what about the move?", { operationId: "turn-2" }),
      run
    ),
    null
  );
  assert.equal(run.sent.length, 2);
});

test("a turn's recall that failed asks again when eve runs it again", async () => {
  // The first request finds Sage locked, and the second is answered.
  const replies = [json({ error: "locked" }, 409)];
  const run = deps(() => replies.shift() ?? json(answer));
  assert.equal(
    await recallForTurn(
      turn("How is Priya doing these days?", { operationId: "turn-1" }),
      run
    ),
    null
  );
  const retried = await recallForTurn(
    turn("How is Priya doing these days?", { operationId: "turn-1" }),
    run
  );
  assert.equal(retried?.messages.length, 4);
  assert.equal(run.sent.length, 2);
});

test("a recall that cannot be made returns null instead of throwing", async () => {
  const cases: [string, RecallDeps][] = [
    ["memory is off", deps(() => json(answer), { enabled: false })],
    ["Sage is locked", deps(() => json({ error: "locked" }, 409))],
    ["Sage is not found", deps(() => json({ error: "not_found" }, 404))],
    ["Sage failed", deps(() => json({ error: "internal" }, 500))],
    [
      "the socket is down",
      deps(() => Promise.reject(new Error("Sage is not running."))),
    ],
    ["the answer is not JSON", deps(() => new Response("not json"))],
    ["the answer is not an answer", deps(() => json("text"))],
    ["the answer is empty", deps(() => json({}))],
    [
      "memory settings cannot be read",
      {
        ...deps(() => json(answer)),
        enabled: () => Promise.reject(new Error("Sage is locked.")),
      },
    ],
  ];
  const results = await Promise.all(
    cases.map(([, run]) =>
      recallForTurn(turn("How is Priya doing these days?"), run)
    )
  );
  for (const [index, [name, run]] of cases.entries()) {
    assert.equal(results[index], null, name);
    // A failed recall leaves the session holding nothing.
    assert.equal(run.held.get("session-1").ids.size, 0, name);
    assert.equal(run.held.get("session-1").aboutDone, false, name);
  }
});

test("a turn with no user message asks Sage for nothing", async () => {
  const run = deps(() => json(answer));
  const empty = {
    messages: [],
    operationId: "empty",
    session: { auth: { current: null }, id: "s" },
    turn: { input: [] },
  };
  assert.equal(await recallForTurn(empty, run), null);
  assert.equal(run.sent.length, 0);
});
