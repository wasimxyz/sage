import assert from "node:assert/strict";
import test from "node:test";

import type { EveMessage, SessionStreamEvent } from "eve/client";

import { replyText, savedEvent, shownMessage } from "./reply-drafts.ts";

const tagPattern = /<\/think>/u;

test("text with no </think> comes back as it is", () => {
  const text = "  That sounds tiring.\n\nWhat helped today?\n";
  assert.equal(replyText(text), text);
  assert.equal(replyText(""), "");
});

test("the reply is the text after the last </think>", () => {
  assert.equal(
    replyText("A first try.\n</think>\n\nThat sounds tiring."),
    "That sounds tiring."
  );
  assert.equal(
    replyText("One.\n</think>Two.\n  </think>\n\nThree, the reply."),
    "Three, the reply."
  );
  assert.equal(replyText("</think>\nThe reply."), "The reply.");
});

test("with nothing after the last </think>, the last piece with text is the reply", () => {
  assert.equal(
    replyText("That sounds tiring.\n</think>"),
    "That sounds tiring."
  );
  assert.equal(replyText("One.\n</think>Two.\n</think>\n \n"), "Two.");
  assert.equal(replyText("</think>"), "");
  assert.equal(replyText(" </think>\n</think> "), "");
});

const mention = "Models close their thinking with </think> before they answer.";

test("a </think> inside a sentence is not a stray tag", () => {
  assert.equal(replyText(mention), mention);
  assert.equal(
    replyText(`A draft.\n</think>\n\n${mention}`),
    mention,
    "a stray tag before it still counts"
  );
});

test("a streaming reply never shows the tag, and swaps the draft for the reply", () => {
  const deltas = [
    "A first",
    " try.",
    "\n</think>",
    "\n\n",
    "That sounds",
    " tiring.",
  ];
  const shownAtEachDelta: string[] = [];
  let streamed = "";
  for (const delta of deltas) {
    streamed += delta;
    shownAtEachDelta.push(replyText(streamed));
  }
  assert.deepEqual(shownAtEachDelta, [
    "A first",
    "A first try.",
    "A first try.",
    "A first try.",
    "That sounds",
    "That sounds tiring.",
  ]);
  for (const text of shownAtEachDelta) {
    assert.doesNotMatch(text, tagPattern);
  }
});

function assistant(parts: EveMessage["parts"]): EveMessage {
  return { id: "m2", parts, role: "assistant" };
}

test("shownMessage keeps only the reply in Sage's text parts", () => {
  const message = assistant([
    { id: "p0", state: "done", text: "Thinking.</think>", type: "reasoning" },
    {
      id: "p1",
      state: "streaming",
      text: "A draft.\n</think>\n\nThe reply.",
      type: "text",
    },
  ]);
  const shown = shownMessage(message);
  assert.deepEqual(shown, {
    id: "m2",
    parts: [
      { id: "p0", state: "done", text: "Thinking.</think>", type: "reasoning" },
      { id: "p1", state: "streaming", text: "The reply.", type: "text" },
    ],
    role: "assistant",
  });
  // The same message gives the same object, so its bubble does not redraw.
  assert.equal(shownMessage(message), shown);
});

test("shownMessage leaves your messages and replies with no stray tag as they are", () => {
  const yours: EveMessage = {
    id: "m1",
    parts: [{ text: "A note.\n</think>\nWhy is that here?", type: "text" }],
    role: "user",
  };
  assert.equal(shownMessage(yours), yours);
  const plain = assistant([
    { id: "p1", state: "done", text: "That sounds tiring.", type: "text" },
  ]);
  assert.equal(shownMessage(plain), plain);
  const mentions = assistant([
    { id: "p1", state: "done", text: mention, type: "text" },
  ]);
  assert.equal(shownMessage(mentions), mentions);
});

function event(type: string, data: Record<string, unknown>) {
  return {
    data,
    meta: { at: "2026-12-02T04:00:00.000Z", position: { index: 0, line: 4 } },
    type,
  } as unknown as SessionStreamEvent;
}

test("savedEvent keeps only the reply in a finished text part", () => {
  const completed = event("content.completed", {
    kind: "text",
    partId: "run-1.1",
    phase: "reply",
    runId: "run-1",
    value: "A draft.\n</think>\n\nThe reply.",
  });
  assert.deepEqual(
    savedEvent(completed),
    event("content.completed", {
      kind: "text",
      partId: "run-1.1",
      phase: "reply",
      runId: "run-1",
      value: "The reply.",
    })
  );
  // The live event stays as eve sent it.
  assert.equal(
    (completed as unknown as { data: { value: string } }).data.value,
    "A draft.\n</think>\n\nThe reply."
  );
});

test("savedEvent leaves every other event as it is", () => {
  const others = [
    event("content.completed", {
      kind: "text",
      partId: "run-1.1",
      phase: "reply",
      value: "That sounds tiring.",
    }),
    event("content.completed", {
      kind: "text",
      partId: "run-1.1",
      phase: "reply",
      value: mention,
    }),
    event("content.completed", {
      kind: "reasoning",
      partId: "run-1.0",
      phase: "narration",
      value: "Thinking.\n</think>\nMore thinking.",
    }),
    event("content.completed", {
      kind: "result",
      partId: "run-1.2",
      phase: "reply",
      value: { note: "\n</think>" },
    }),
    event("content.delta", { delta: "A draft.\n</think>", partId: "run-1.1" }),
    event("delivery.consumed", {
      deliveryId: "d1",
      parts: [{ kind: "text", text: "A note.\n</think>\nWhy is that here?" }],
    }),
  ];
  for (const other of others) {
    assert.equal(savedEvent(other), other);
  }
});
