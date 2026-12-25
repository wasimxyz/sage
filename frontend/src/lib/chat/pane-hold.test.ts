import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createPaneHold } from "./pane-hold.ts";

/** A promise the test settles by hand. */
function gate(): {
  fail: (error: Error) => void;
  open: () => void;
  wait: Promise<void>;
} {
  let open: () => void = () => undefined;
  let fail: (error: Error) => void = () => undefined;
  const wait = new Promise<void>((resolve, reject) => {
    open = resolve;
    fail = reject;
  });
  return { fail, open, wait };
}

const never = (): Promise<void> => new Promise<void>(() => undefined);
const turn = (): Promise<void> =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });

test("with nothing held, a change of pane runs at once", () => {
  const hold = createPaneHold({ sleep: never });
  let ran = false;
  hold.after(() => {
    ran = true;
  });
  assert.equal(ran, true);
});

test("a change of pane waits for the message, then runs in order", async () => {
  const hold = createPaneHold({ sleep: never });
  const sending = gate();
  const ran: string[] = [];
  hold.hold(sending.wait);
  hold.after(() => ran.push("first"));
  hold.after(() => ran.push("second"));
  await turn();
  assert.deepEqual(ran, []);
  sending.open();
  await turn();
  assert.deepEqual(ran, ["first", "second"]);
  // The hold is over, so the next one runs at once.
  hold.after(() => ran.push("third"));
  assert.deepEqual(ran, ["first", "second", "third"]);
});

test("a send that fails lets the pane go", async () => {
  const hold = createPaneHold({ sleep: never });
  const sending = gate();
  let ran = false;
  hold.hold(sending.wait);
  hold.after(() => {
    ran = true;
  });
  sending.fail(new Error("Could not send the message."));
  await turn();
  assert.equal(ran, true);
});

test("a send that hangs holds the pane only for the time allowed", async () => {
  const time = gate();
  const asked: number[] = [];
  const hold = createPaneHold({
    ms: 2000,
    sleep: (ms) => {
      asked.push(ms);
      return time.wait;
    },
  });
  let ran = false;
  hold.hold(never());
  hold.after(() => {
    ran = true;
  });
  await turn();
  assert.equal(ran, false);
  assert.deepEqual(asked, [2000]);
  time.open();
  await turn();
  assert.equal(ran, true);
});

test("a second message sent meanwhile is waited for too", async () => {
  const hold = createPaneHold({ sleep: never });
  const first = gate();
  const second = gate();
  let ran = false;
  hold.hold(first.wait);
  hold.after(() => {
    ran = true;
  });
  hold.hold(second.wait);
  first.open();
  await turn();
  assert.equal(ran, false);
  second.open();
  await turn();
  assert.equal(ran, true);
});

// Node can't render Chat, so these read its source.
const chatScreen = readFileSync(
  new URL("../../components/chat-screen.tsx", import.meta.url),
  "utf8"
);
const chatProvider = readFileSync(
  new URL("../../components/chat-provider.tsx", import.meta.url),
  "utf8"
);
const submit = chatScreen.slice(
  chatScreen.indexOf("const handleSubmit = useCallback("),
  chatScreen.indexOf("const stopTurn = useCallback(")
);
const holdsUntilSessionSaved =
  /holdPane\(sent\.then\(\(\) => sessionSaved\)\);/u;
const refusesSecondReturn = /submittingRef\.current \|\|/u;
const refusesDuringPass = /storedChatsPassRunning\(\) \|\|/u;
const checksPaneBeforeSend =
  /await storedChatsPassDone\(\);[\s\S]*?if \(!isPaneAlive\(aliveRef\)\) \{\s*return;\s*\}[\s\S]*?await sendTurn\(next\);/u;
const newChatWaits =
  /const newChat = useCallback\(\(\) => \{\s*paneHold\.after\(\(\) => \{/u;
const openConversationWaits =
  /const openConversation = useCallback\(\s*\(id: number, focus\?: ChatFocus\) => \{\s*paneHold\.after\(\(\) => \{/u;
const resolvesOnSessionSave =
  /const saved = persistLater\(\{\s*eveSessionId: session\?\.sessionId \?\? null,[\s\S]*?sessionSavedRef\.current\?\.\(saved\);/u;

test("a sent message holds the pane until its session id is saved", () => {
  assert.ok(submit.length > 0, "handleSubmit is missing");
  assert.match(submit, holdsUntilSessionSaved);
  assert.match(chatScreen, resolvesOnSessionSave);
});

test("a message is not taken twice, or while the pass at launch runs", () => {
  assert.match(submit, refusesSecondReturn);
  assert.match(submit, refusesDuringPass);
});

test("a closed pane sends nothing", () => {
  assert.match(submit, checksPaneBeforeSend);
});

test("New chat and opening a chat wait for the hold", () => {
  assert.match(chatProvider, newChatWaits);
  assert.match(chatProvider, openConversationWaits);
});
