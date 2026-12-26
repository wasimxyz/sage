import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  createMessageOnItsWay,
  type MessageSteps,
  sendMessage,
} from "./message-send.ts";

const turn = (): Promise<void> =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });

/**
 * What `answer` settled with, or "waiting" if it has not. A test that awaited a
 * promise nothing settles would hang instead of failing.
 */
async function answerOf(
  answer: Promise<boolean>
): Promise<boolean | "waiting"> {
  let seen: boolean | "waiting" = "waiting";
  answer
    .then((value) => {
      seen = value;
    })
    .catch(() => undefined);
  await turn();
  return seen;
}

/** The steps of a send that goes well in a new chat, and the order they ran. */
function newChatSteps(changes: Partial<MessageSteps> = {}): {
  ran: string[];
  steps: MessageSteps;
} {
  const ran: string[] = [];
  let saved = false;
  const steps: MessageSteps = {
    checkServer: () => {
      ran.push("check the server");
      return Promise.resolve();
    },
    isPaneOpen: () => true,
    isSaved: () => saved,
    saveNewChat: () => {
      ran.push("save the chat");
      saved = true;
      return Promise.resolve();
    },
    send: () => {
      ran.push("send");
      return Promise.resolve();
    },
    sessionSaved: () => {
      ran.push("wait for the session id");
      return Promise.resolve(true);
    },
    ...changes,
  };
  return { ran, steps };
}

test("a new chat is saved before its first message goes out", async () => {
  const { ran, steps } = newChatSteps();
  assert.equal(await sendMessage(steps), true);
  assert.deepEqual(ran, [
    "check the server",
    "save the chat",
    "send",
    "wait for the session id",
  ]);
  // The chat has a row now, so the next message does not save it again.
  ran.length = 0;
  assert.equal(await sendMessage(steps), true);
  assert.deepEqual(ran, [
    "check the server",
    "send",
    "wait for the session id",
  ]);
});

test("a message saves no chat while the server is gone", async () => {
  const gone = new Error("Sage's Chat server is not listening.");
  const { ran, steps } = newChatSteps({
    checkServer: () => Promise.reject(gone),
  });
  await assert.rejects(sendMessage(steps), gone);
  assert.deepEqual(ran, []);
});

test("a pane that closes before the first save saves and sends nothing", async () => {
  const { ran, steps } = newChatSteps({ isPaneOpen: () => false });
  assert.equal(await sendMessage(steps), false);
  assert.deepEqual(ran, ["check the server"]);
});

test("a pane that closes during the first save sends nothing", async () => {
  let open = true;
  const { ran, steps } = newChatSteps({
    isPaneOpen: () => open,
    saveNewChat: () => {
      open = false;
      return Promise.resolve();
    },
  });
  assert.equal(await sendMessage(steps), false);
  assert.deepEqual(ran, ["check the server"]);
});

test("a message is part of its chat only once the session id is saved", async () => {
  let save: (saved: boolean) => void = () => undefined;
  const { steps } = newChatSteps({
    sessionSaved: () =>
      new Promise<boolean>((resolve) => {
        save = resolve;
      }),
  });
  const kept = sendMessage(steps);
  assert.equal(await answerOf(kept), "waiting");
  save(false);
  assert.equal(await answerOf(kept), false);
});

test("a message is on its way from Return until it is part of its chat", async () => {
  const message = createMessageOnItsWay();
  assert.equal(message.isActive(), false);
  let arrive: (kept: boolean) => void = () => undefined;
  const kept = message.start();
  assert.equal(message.isActive(), true);
  const attempt = message.attempt(
    () =>
      new Promise<boolean>((resolve) => {
        arrive = resolve;
      }),
    () => assert.fail("the send did not fail")
  );
  assert.equal(await answerOf(kept), "waiting");
  assert.equal(message.isActive(), true);
  arrive(true);
  await attempt;
  assert.equal(await answerOf(kept), true);
  // The next Return sends again.
  assert.equal(message.isActive(), false);
  const next = message.start();
  await message.attempt(
    () => Promise.resolve(true),
    () => false
  );
  assert.equal(await answerOf(next), true);
});

test("a message that failed is no longer on its way", async () => {
  const message = createMessageOnItsWay();
  const kept = message.start();
  const down = new Error("Down.");
  const heard: unknown[] = [];
  await message.attempt(
    () => Promise.reject(down),
    (error) => {
      heard.push(error);
      return false;
    }
  );
  assert.deepEqual(heard, [down]);
  assert.equal(await answerOf(kept), false);
  assert.equal(message.isActive(), false);
});

test("a message that is sent again stays on its way until the second try ends", async () => {
  const message = createMessageOnItsWay();
  const kept = message.start();
  await message.attempt(
    () => Promise.reject(new Error("The session is no longer active.")),
    () => true
  );
  assert.equal(await answerOf(kept), "waiting");
  assert.equal(message.isActive(), true);
  await message.attempt(
    () => Promise.resolve(true),
    () => false
  );
  assert.equal(await answerOf(kept), true);
  assert.equal(message.isActive(), false);
});

test("a recovery that cannot save ends the message it was to send again", async () => {
  const message = createMessageOnItsWay();
  const kept = message.start();
  await message.attempt(
    () => Promise.reject(new Error("The session is no longer active.")),
    () => true
  );
  message.finish(false);
  assert.equal(await answerOf(kept), false);
  assert.equal(message.isActive(), false);
});

// Node can't render Chat, so these read how the screen uses the steps above.
const chatScreen = readFileSync(
  new URL("../../components/chat-screen.tsx", import.meta.url),
  "utf8"
);
/** The source from `start` up to the next `end`. */
function section(start: string, end: string): string {
  const from = chatScreen.indexOf(start);
  assert.ok(from >= 0, `${start} is missing`);
  const to = chatScreen.indexOf(end, from);
  assert.ok(to > from, `${end} is missing`);
  return chatScreen.slice(from, to);
}
const submit = section(
  "const handleSubmit = useCallback(",
  "const stopTurn = useCallback("
);
const refusesSecondReturn = /messageOnItsWay\.isActive\(\) \|\|/u;
const refusesDuringPass = /storedChatsPassRunning\(\) \|\|/u;
const holdsThenSends =
  /holdPane\(messageOnItsWay\.start\(\)\);\s*messageOnItsWay\s*\.attempt\(\s*\(\) =>\s*sendMessage\(\{/u;
const passesTheSteps =
  /isPaneOpen: \(\) => isPaneAlive\(aliveRef\),\s*isSaved: \(\) => idRef\.current !== null,[\s\S]*?send: \(\) => sendTurn\(next\),\s*sessionSaved,\s*\}\),\s*sendFailed\s*\)/u;
const sendsAgainAsTheSameMessage =
  /messageOnItsWay\s*\.attempt\(\s*\(\) => deliverMessage\(\{ send: \(\) => sendTurn\(next\), sessionSaved \}\),\s*sendFailed\s*\)/u;
const staysWhileSentAgain =
  /handleAgentErrorRef\.current\(error\);\s*return pendingResendRef\.current !== null;/u;
const endsWhenRecoveryFails =
  /pendingResendRef\.current = null;\s*messageOnItsWay\.finish\(false\);/u;
const keepsTheSave =
  /sessionSaveRef\.current = persistLater\(\{\s*eveSessionId: session\?\.sessionId \?\? null,/u;
const forgetsTheLastSave =
  /sessionSaveRef\.current = null;\s*sendingRef\.current = true;/u;
const readsTheSave = /\(await sessionSaveRef\.current\) \?\? true/u;
const saysWhenASaveFailed =
  /await persist\(next\);\s*return true;\s*\} catch \(error\) \{[\s\S]*?return false;/u;
const survivesARecovery =
  /const \[turnRefs\] = useState<TurnRefs>\(\(\) => \(\{[^}]*messageOnItsWay: createMessageOnItsWay\(\),/u;

test("Return is refused while a message is on its way or the pass at launch runs", () => {
  assert.match(submit, refusesSecondReturn);
  assert.match(submit, refusesDuringPass);
});

test("Return holds the pane for the message it sends", () => {
  assert.match(submit, holdsThenSends);
  assert.match(submit, passesTheSteps);
});

test("the Chat screen waits for the save of the id its last send brought", () => {
  assert.match(section("onSessionChange: (", "prepareSend:"), keepsTheSave);
  assert.match(
    section("const sendTurn = useCallback(", "const sessionSaved ="),
    forgetsTheLastSave
  );
  assert.match(
    section("const sessionSaved = useCallback(", "const sendFailed ="),
    readsTheSave
  );
  assert.match(
    section("const persistLater = useCallback(", "const recoverDeadSession ="),
    saysWhenASaveFailed
  );
});

test("a message sent again in a new session is the same message on its way", () => {
  assert.match(chatScreen, survivesARecovery);
  assert.match(chatScreen, sendsAgainAsTheSameMessage);
  assert.match(
    section("const sendFailed = useCallback(", "// A turn that settled"),
    staysWhileSentAgain
  );
  assert.match(
    section("const recoverDeadSession = useCallback(", "const downCopy ="),
    endsWhenRecoveryFails
  );
});
