import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  ClientError,
  ClientSessionStrandedError,
  SessionNotActiveError,
  SessionStore,
  type SessionStreamEvent,
} from "eve/client";

import { convertChatEvents } from "./legacy-events.ts";
import {
  agentErrorStep,
  buildHistoryTranscript,
  historyClientContext,
  isEndedSessionError,
  returnToBox,
  type SentMessage,
  unansweredText,
} from "./session-recovery.ts";
import { legacyRecoveredChat, legacySession } from "./test-chats.ts";

const jsonHeaders = { "content-type": "application/json" };

// Node can't render the Chat screen, so one test reads its source.
const chatScreen = readFileSync(
  new URL("../../components/chat-screen.tsx", import.meta.url),
  "utf8"
);
const marksMessageBeforeSave =
  /pendingResendRef\.current = unanswered;\s*persist\(/u;
const ignoresMarkedMessage =
  /const step = agentErrorStep\(\s*error,\s*unanswered,\s*pendingResendRef\.current,?\s*\);\s*if \(step === "ignore"\) \{\s*return;\s*\}/u;

function serverError(status: number, body: object): ClientError {
  return new ClientError(status, JSON.stringify(body), jsonHeaders);
}

test("isEndedSessionError accepts every way eve reports a dead session", () => {
  const ended = [
    serverError(409, {
      code: "session_not_active",
      error: "The session is no longer active.",
      ok: false,
    }),
    new ClientSessionStrandedError(
      409,
      JSON.stringify({
        code: "session_stranded",
        error: "The session was built by another eve version.",
        eveVersion: "0.66.3",
        ok: false,
      }),
      jsonHeaders,
      { eveVersion: "0.66.3" }
    ),
    serverError(410, {
      code: "session_expired",
      error: "The session history has expired.",
      ok: false,
    }),
    serverError(404, { error: "Session not found.", ok: false }),
    new SessionNotActiveError(),
  ];
  for (const error of ended) {
    assert.equal(isEndedSessionError(error), true, error.message);
  }
});

test("isEndedSessionError rejects other failures", () => {
  const live = [
    serverError(404, { error: "Not found.", ok: false }),
    serverError(409, { code: "turn_in_progress", error: "Busy.", ok: false }),
    serverError(503, { code: "session_expired", error: "Down.", ok: false }),
    new Error("Load failed"),
    new SessionNotActiveError({ retryable: true }),
    "The session is no longer active.",
  ];
  for (const error of live) {
    assert.equal(isEndedSessionError(error), false, String(error));
  }
});

test("buildHistoryTranscript lists what you and Sage said in every session", () => {
  assert.equal(
    buildHistoryTranscript(convertChatEvents(legacyRecoveredChat)),
    [
      "**User**\nHow did I sleep last week?",
      "**Assistant**\nNothing from last week.",
      "**User**\nAnd the week before?",
      "**Assistant**\nYou slept well.",
    ].join("\n\n")
  );
});

test("buildHistoryTranscript leaves out the draft before a stray </think>", () => {
  const events = convertChatEvents([
    {
      data: { message: "A note.\n</think>\nStill mine." },
      type: "message.received",
    },
    {
      data: { message: "A draft.\n</think>\n\nYou slept well." },
      type: "message.completed",
    },
  ]);
  assert.equal(
    buildHistoryTranscript(events),
    [
      "**User**\nA note.\n</think>\nStill mine.",
      "**Assistant**\nYou slept well.",
    ].join("\n\n")
  );
});

test("buildHistoryTranscript keeps the newest turns past the limit", () => {
  const long = "word ".repeat(1200);
  const events = convertChatEvents([
    { data: { message: long }, type: "message.received" },
    { data: { message: long }, type: "message.completed" },
    { data: { message: long }, type: "message.received" },
    { data: { message: "The newest reply." }, type: "message.completed" },
  ]);
  const transcript = buildHistoryTranscript(events);
  assert.equal(transcript.startsWith("_Earlier messages were omitted._"), true);
  assert.equal(transcript.endsWith("**Assistant**\nThe newest reply."), true);
  assert.equal(
    new TextEncoder().encode(transcript).byteLength <= 12 * 1024,
    true
  );
});

test("historyClientContext is empty for a chat with nothing said", () => {
  assert.equal(historyClientContext([]), undefined);
  assert.equal(
    historyClientContext(convertChatEvents(legacyRecoveredChat))?.startsWith(
      "The earlier conversation was restored"
    ),
    true
  );
});

/**
 * Sends a message through eve's own store to a fake server, which streams
 * `events` and then loses the session, as turning encryption on does. Gives
 * the text Chat would send again.
 */
async function resendAfterSessionLoss(
  events: readonly SessionStreamEvent[],
  deliveryId: string
): Promise<string | null> {
  const lines = new Map<number, { at: string; facts: unknown[] }>();
  for (const { meta, ...fact } of events) {
    const line = lines.get(meta.position.line) ?? { at: meta.at, facts: [] };
    line.facts.push(fact);
    lines.set(meta.position.line, line);
  }
  const realFetch = globalThis.fetch;
  let streams = 0;
  globalThis.fetch = (_input, init) => {
    if (init?.method === "POST") {
      return Promise.resolve(
        Response.json({ deliveryId, sessionId: "sess_1" }, { status: 202 })
      );
    }
    streams += 1;
    // eve tries a 404 again for about 40 seconds, and a 410 not at all.
    return Promise.resolve(
      streams > 1
        ? Response.json(
            { code: "session_expired", error: "Gone.", ok: false },
            { status: 410 }
          )
        : new Response(
            [...lines.values()]
              .map((line) => `${JSON.stringify(line)}\n`)
              .join(""),
            {
              headers: {
                "x-eve-stream-tail-index": "-1",
                "x-eve-stream-version": "27",
              },
            }
          )
    );
  };
  const store = new SessionStore({ baseUrl: "http://127.0.0.1:1" });
  let sent: SentMessage = { deliveryId: null, text: "How did I sleep?" };
  const lost = new Promise<string | null>((resolve) => {
    store.setCallbacks({
      onError: (error) => {
        assert.equal(isEndedSessionError(error), true);
        resolve(unansweredText(sent, store.snapshot.events));
      },
    });
  });
  try {
    const delivery = await store.send({ message: sent.text });
    sent = { ...sent, deliveryId: delivery.deliveryId };
    return await lost;
  } finally {
    store.newSession();
    globalThis.fetch = realFetch;
  }
}

const answeredTurn = convertChatEvents(legacySession);
const settledAt = answeredTurn.findIndex(
  (event) => event.type === "turn.settled"
);
const answered = answeredTurn.find(
  (event) => event.type === "delivery.settled"
);

test("an answered message is not sent again when its session goes away", async () => {
  assert.ok(answered?.type === "delivery.settled");
  assert.equal(
    await resendAfterSessionLoss(answeredTurn, answered.data.deliveryId),
    null
  );
});

test("a message whose reply was cut off is sent again", async () => {
  assert.ok(answered?.type === "delivery.settled");
  assert.equal(
    await resendAfterSessionLoss(
      answeredTurn.slice(0, settledAt),
      answered.data.deliveryId
    ),
    "How did I sleep?"
  );
});

test("unansweredText keeps a message the server has not taken", () => {
  assert.equal(unansweredText(null, answeredTurn), null);
  // An earlier message's answer says nothing about this one.
  assert.equal(
    unansweredText({ deliveryId: null, text: "And today?" }, answeredTurn),
    "And today?"
  );
});

test("a message put back in the box is never sent again by Chat", () => {
  // The Chat server was down, so eve never took the message.
  const lastSent: { current: SentMessage | null } = {
    current: { deliveryId: null, text: "And today?" },
  };
  let box = "";
  const setText = (text: string) => {
    box = text;
  };
  const refused = unansweredText(lastSent.current, answeredTurn);
  assert.equal(refused, "And today?");
  returnToBox("And today?", lastSent, setText);
  assert.equal(box, "And today?");
  // The open chat's stream gives up later, after you typed something else.
  assert.equal(unansweredText(lastSent.current, answeredTurn), null);
});

// eve tries a stream's 404 or 409 again for about 40 seconds, but not a 410.
const sessionExpired = () =>
  Response.json(
    { code: "session_expired", error: "Gone.", ok: false },
    { status: 410 }
  );

/** A request that waits until eve gives up on it. */
function untilAborted(init: RequestInit | undefined): Promise<Response> {
  return new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => {
      reject(init.signal?.reason);
    });
  });
}

/**
 * Sends a message into a saved session through eve's own store, and lists what
 * Chat does each time eve reports the failure. A recovery replaces the store a
 * moment later, as the Chat screen does once it has saved the chat.
 */
async function stepsForFailedSend(
  answer: (init: RequestInit | undefined) => Promise<Response>
): Promise<string[]> {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (_input, init) => answer(init);
  const store = new SessionStore({
    baseUrl: "http://127.0.0.1:1",
    initialSession: { sessionId: "sess_1", streamIndex: 0 },
  });
  const text = "And today?";
  const steps: string[] = [];
  let resending: string | null = null;
  const report = (error: unknown) => {
    const unanswered = unansweredText(
      { deliveryId: null, text },
      store.snapshot.events
    );
    const step = agentErrorStep(error, unanswered, resending);
    steps.push(step);
    if (step === "recover") {
      resending = unanswered;
      setTimeout(() => store.newSession(), 0);
    }
  };
  store.setCallbacks({ onError: report });
  try {
    await store.send({ message: text }).catch(report);
    return steps;
  } finally {
    store.newSession();
    globalThis.fetch = realFetch;
  }
}

test("a send into a dead session is only sent again", async () => {
  assert.deepEqual(
    await stepsForFailedSend((init) =>
      init?.method === "POST"
        ? Promise.resolve(sessionExpired())
        : untilAborted(init)
    ),
    ["recover", "ignore"]
  );
});

test("a send still on its way when its session is given up is only sent again", async () => {
  assert.deepEqual(
    await stepsForFailedSend((init) =>
      init?.method === "POST"
        ? untilAborted(init)
        : Promise.resolve(sessionExpired())
    ),
    ["recover", "ignore"]
  );
});

test("a send that fails for another reason is shown", async () => {
  assert.deepEqual(
    await stepsForFailedSend((init) =>
      init?.method === "POST"
        ? Promise.resolve(
            Response.json({ error: "Down.", ok: false }, { status: 500 })
          )
        : untilAborted(init)
    ),
    // eve reports it twice, with the same error and so the same words.
    ["show", "show"]
  );
});

test("agentErrorStep recovers an idle chat with nothing to send again", () => {
  assert.equal(
    agentErrorStep(new SessionNotActiveError(), null, null),
    "recover"
  );
});

test("the Chat screen asks agentErrorStep before it puts a message back", () => {
  // The first error marks the message, and a second one finds the mark.
  assert.match(chatScreen, marksMessageBeforeSave);
  const handler = chatScreen.slice(
    chatScreen.indexOf("const handleAgentError = useCallback(")
  );
  const beforeBox = handler.slice(0, handler.indexOf("returnToBox("));
  assert.match(beforeBox, ignoresMarkedMessage);
});
