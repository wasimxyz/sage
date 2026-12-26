import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createPaneHold } from "./pane-hold.ts";

/** A promise the test settles by hand. */
function gate<T>(): {
  fail: (error: Error) => void;
  open: (value: T) => void;
  wait: Promise<T>;
} {
  let open: (value: T) => void = () => undefined;
  let fail: (error: Error) => void = () => undefined;
  const wait = new Promise<T>((resolve, reject) => {
    open = resolve;
    fail = reject;
  });
  return { fail, open, wait };
}

const never = (): Promise<never> => new Promise<never>(() => undefined);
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
  const sending = gate<boolean>();
  const ran: string[] = [];
  hold.hold(sending.wait);
  hold.after(() => ran.push("first"));
  hold.after(() => ran.push("second"));
  await turn();
  assert.deepEqual(ran, []);
  sending.open(true);
  await turn();
  assert.deepEqual(ran, ["first", "second"]);
  // The hold is over, so the next one runs at once.
  hold.after(() => ran.push("third"));
  assert.deepEqual(ran, ["first", "second", "third"]);
});

test("changes that waited run before any other task, so React draws none between", async () => {
  const hold = createPaneHold({ sleep: never });
  const sending = gate<boolean>();
  const ran: string[] = [];
  hold.hold(sending.wait);
  hold.after(() => {
    ran.push("first");
    setTimeout(() => ran.push("React draws"), 0);
  });
  hold.after(() => ran.push("second"));
  sending.open(true);
  await turn();
  await turn();
  assert.deepEqual(ran, ["first", "second", "React draws"]);
});

test("a send that fails drops the changes that waited", async () => {
  for (const settle of [
    (sending: ReturnType<typeof gate<boolean>>) => sending.open(false),
    (sending: ReturnType<typeof gate<boolean>>) =>
      sending.fail(new Error("Could not send the message.")),
  ]) {
    const hold = createPaneHold({ sleep: never });
    const sending = gate<boolean>();
    const ran: string[] = [];
    hold.hold(sending.wait);
    hold.after(() => ran.push("new chat"));
    hold.after(() => ran.push("deleted chat"), { always: true });
    hold.after(() => ran.push("another chat"));
    settle(sending);
    // biome-ignore lint/performance/noAwaitInLoops: one hold at a time
    await turn();
    // A deleted chat leaves the pane however the send went.
    assert.deepEqual(ran, ["deleted chat"]);
    // The pane is free again, so asking once more works.
    hold.after(() => ran.push("new chat"));
    assert.deepEqual(ran, ["deleted chat", "new chat"]);
  }
});

test("a send that hangs holds the pane only for the time allowed", async () => {
  const time = gate<void>();
  const asked: number[] = [];
  const hold = createPaneHold({
    ms: 2000,
    sleep: (ms) => {
      asked.push(ms);
      return time.wait;
    },
  });
  const sending = gate<boolean>();
  const ran: string[] = [];
  hold.hold(sending.wait);
  hold.after(() => ran.push("new chat"));
  await turn();
  assert.deepEqual(ran, []);
  assert.deepEqual(asked, [2000]);
  time.open();
  await turn();
  // The message may still arrive, and another chat would cut it off.
  assert.deepEqual(ran, []);
  hold.after(() => ran.push("asked again"));
  assert.deepEqual(ran, ["asked again"]);
  sending.open(true);
  await turn();
  assert.deepEqual(ran, ["asked again"]);
});

test("a second message sent meanwhile is waited for too", async () => {
  const hold = createPaneHold({ sleep: never });
  const first = gate<boolean>();
  const second = gate<boolean>();
  let ran = false;
  hold.hold(first.wait);
  hold.after(() => {
    ran = true;
  });
  hold.hold(second.wait);
  first.open(true);
  await turn();
  assert.equal(ran, false);
  second.open(true);
  await turn();
  assert.equal(ran, true);
});

// Node can't render Chat, so these read how the provider uses the hold.
const chatProvider = readFileSync(
  new URL("../../components/chat-provider.tsx", import.meta.url),
  "utf8"
);
const newChatWaits =
  /const newChat = useCallback\(\(\) => \{\s*paneHold\.after\(showNewChat\);/u;
const openConversationWaits =
  /const openConversation = useCallback\(\s*\(id: number, focus\?: ChatFocus\) => \{\s*paneHold\.after\(\(\) => showConversation\(id, focus\)\);/u;
const deleteAlwaysRuns =
  /paneHold\.after\(\s*\(\) => \{\s*const \{ current \} = selectionRef;[\s\S]*?current\.id === id &&\s*isHidden\("chat", id\)\s*\) \{\s*closedPane = true;\s*showNewChat\(\);\s*\}\s*\},\s*\{ always: true \}\s*\);/u;
const undoAlwaysRuns =
  /onUndo: \(\) => \{\s*paneHold\.after\(\s*\(\) => \{\s*if \(closedPane\) \{\s*showConversation\(id\);\s*\}\s*\},\s*\{ always: true \}\s*\);/u;
const changesBothAtOnce =
  /const next = change\(selectionRef\.current\);\s*selectionRef\.current = next;\s*setSelection\(next\);/u;
const readsLatestSelection =
  /if \(keepsOpenPane\(selectionRef\.current, id\)\)/u;

/** How many times `part` appears in the provider. */
function count(part: string): number {
  return chatProvider.split(part).length - 1;
}

test("New chat and opening a chat wait for the hold", () => {
  assert.match(chatProvider, newChatWaits);
  assert.match(chatProvider, openConversationWaits);
});

test("deleting the open chat waits too, and runs however the send went", () => {
  assert.match(chatProvider, deleteAlwaysRuns);
  assert.match(chatProvider, undoAlwaysRuns);
});

test("a change that waited decides with the chat the one before it left", () => {
  // The ref moves with the state, never in an effect after React has drawn.
  assert.match(chatProvider, changesBothAtOnce);
  assert.equal(count("setSelection("), 1);
  assert.equal(count("selectionRef.current = "), 1);
  assert.match(chatProvider, readsLatestSelection);
});
