import assert from "node:assert/strict";
import test from "node:test";

import { recallInput } from "../agent/lib/memory-text.ts";

function user(text: string) {
  return { content: text, role: "user" };
}

function assistant(text: string) {
  return { content: [{ text, type: "text" }], role: "assistant" };
}

// A lone surrogate does not survive being written as UTF-8 and read back.
function roundTrip(text: string): string {
  return new TextDecoder().decode(new TextEncoder().encode(text));
}

function recall(messages: unknown[], input: unknown = messages.slice(-1)) {
  return recallInput({ messages, turn: { input } });
}

const subject = "I had lunch with my sister Maya and we talked about the move";

test("a message of enough words is searched on its own", () => {
  const input = recall([
    user(subject),
    assistant("That sounds nice."),
    user("Maya is staying with us until the end of June"),
  ]);
  assert.deepEqual(input, {
    latest: "Maya is staying with us until the end of June",
    texts: ["Maya is staying with us until the end of June"],
  });
});

test("a short message brings the user message before it and Sage's last reply", () => {
  const input = recall([
    user(subject),
    assistant("That sounds nice. How did it go?"),
    user("what about her?"),
  ]);
  assert.deepEqual(input, {
    latest: "what about her?",
    texts: [subject, "That sounds nice. How did it go?", "what about her?"],
  });
});

test("only the last reply counts, and only the user message just before the newest", () => {
  const input = recall([
    user("first message about Priya"),
    assistant("An old reply."),
    user(subject),
    assistant("Maya sounds close to you."),
    assistant("Tell me more about the move."),
    user("ok"),
  ]);
  assert.deepEqual(input?.texts, [
    subject,
    "Tell me more about the move.",
    "ok",
  ]);
  assert.equal(input?.latest, "ok");
});

test("five words is short and six is not", () => {
  const five = recall([
    user(subject),
    assistant("Go on."),
    user("and then what happened next"),
  ]);
  assert.deepEqual(five?.texts, [
    subject,
    "Go on.",
    "and then what happened next",
  ]);
  const six = recall([
    user(subject),
    assistant("Go on."),
    user("and then what happened next time"),
  ]);
  assert.deepEqual(six?.texts, ["and then what happened next time"]);
});

test("a short first message has nothing before it to add", () => {
  assert.deepEqual(recall([user("hi")]), { latest: "hi", texts: ["hi"] });
});

test("a short message with no reply before it adds the user message alone", () => {
  assert.deepEqual(recall([user(subject), user("why?")])?.texts, [
    subject,
    "why?",
  ]);
});

test("a long older message keeps its end, and a long reply too", () => {
  const older = `${"first sentence. ".repeat(200)}the last thing I said before`;
  const reply = `${"a reply. ".repeat(400)}and the end of the reply`;
  const input = recall([user(older), assistant(reply), user("why?")]);
  const [first, second, newest] = input?.texts ?? [];
  assert.ok((first?.length ?? 0) <= 1000);
  assert.ok(first?.endsWith("the last thing I said before"));
  assert.ok((second?.length ?? 0) <= 1000);
  assert.ok(second?.endsWith("and the end of the reply"));
  assert.equal(newest, "why?");
});

test("a long newest message is cut and nothing is added to it", () => {
  const long = "word ".repeat(2000);
  const input = recall([user(subject), assistant("Go on."), user(long)]);
  assert.equal(input?.texts.length, 1);
  assert.ok((input?.latest.length ?? 0) <= 4000);
  assert.equal(input?.texts[0], input?.latest);
  assert.equal(input?.latest.includes("Maya"), false);
  assert.ok(input?.latest.startsWith("word word"));
});

test("a cut never splits an emoji", () => {
  const older = "🎉".repeat(700);
  const input = recall([user(older), assistant("Hm."), user("why?")]);
  for (const text of input?.texts ?? []) {
    // A lone surrogate would make the request body invalid text.
    assert.equal(roundTrip(text), text);
  }
  assert.ok((input?.texts[0]?.length ?? 0) <= 1000);
  const long = recall([user("🎉".repeat(5000))]);
  assert.equal(roundTrip(long?.latest ?? ""), long?.latest);
  assert.ok((long?.latest.length ?? 0) <= 4000);
});

test("message content in parts is read, and other roles and empty text are skipped", () => {
  const input = recall([
    {
      content: [
        { text: "I walked ", type: "text" },
        { text: "the creek trail", type: "text" },
      ],
      role: "user",
    },
    assistant("Nice."),
    { content: [], role: "user" },
    { content: "tool output", role: "tool" },
    user("and then?"),
  ]);
  assert.deepEqual(input?.texts, [
    "I walked the creek trail",
    "Nice.",
    "and then?",
  ]);
});

test("a reply's reasoning and tool calls are not what Sage said", () => {
  const input = recall([
    user(subject),
    {
      content: [
        { text: "Thinking about Maya's move.", type: "reasoning" },
        { toolCallId: "1", toolName: "search_journal", type: "tool-call" },
        { text: "Maya sounds close to you.", type: "text" },
      ],
      role: "assistant",
    },
    user("ok"),
  ]);
  assert.deepEqual(input?.texts, [subject, "Maya sounds close to you.", "ok"]);
});

test("the turn's own input is used when the conversation has no user message", () => {
  assert.deepEqual(
    recallInput({ messages: [], turn: { input: "How is Maya?" } }),
    { latest: "How is Maya?", texts: ["How is Maya?"] }
  );
  assert.deepEqual(
    recallInput({
      messages: undefined,
      turn: { input: [user("How is Maya?")] },
    }),
    { latest: "How is Maya?", texts: ["How is Maya?"] }
  );
  assert.equal(recallInput({ messages: [], turn: { input: [] } }), null);
  assert.equal(recallInput({ messages: [], turn: { input: undefined } }), null);
  // A conversation of Sage's replies alone has no newest user message.
  assert.equal(
    recallInput({ messages: [assistant("Hello.")], turn: { input: [] } }),
    null
  );
});

// eve keeps its own notes in the history as user-role messages with a `kind`
// other than "user": the compaction checkpoint, "Continue." after a compaction,
// and the retry note after a failed attempt. They are not the user's words.
test("eve's own user-role notes are not taken for the user's messages", () => {
  const checkpoint = {
    content: "Summary of our conversation so far:",
    kind: "context.compaction",
    role: "user",
  };
  const summary = {
    content: "The user talked about Maya and the move.",
    role: "assistant",
  };
  const followUp = { content: "what about her?", kind: "user", role: "user" };
  // The summary a compaction leaves is the last reply, and names who it was about.
  assert.deepEqual(recall([checkpoint, summary, followUp], [followUp]), {
    latest: "what about her?",
    texts: ["The user talked about Maya and the move.", "what about her?"],
  });

  const continuation = {
    content: "Continue.",
    kind: "execution.continuation",
    role: "user",
  };
  const subjectMessage = { content: subject, kind: "user", role: "user" };
  assert.deepEqual(
    recall(
      [
        subjectMessage,
        assistant("Go on."),
        continuation,
        assistant("Hm."),
        followUp,
      ],
      [followUp]
    )?.texts,
    [subject, "Hm.", "what about her?"]
  );
  // A note of eve's after the user's message is not the newest message.
  assert.equal(
    recall([user(subject), assistant("Go on."), checkpoint])?.latest,
    subject
  );
});
