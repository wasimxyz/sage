import assert from "node:assert/strict";
import test from "node:test";

import { recallText } from "../agent/lib/memory-text.ts";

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
  return recallText({ messages, turn: { input } });
}

const subject = "I had lunch with my sister Maya and we talked about the move";

test("a message of enough words is searched on its own", () => {
  const text = recall([
    user(subject),
    assistant("That sounds nice."),
    user("Maya is staying with us until the end of June"),
  ]);
  assert.equal(text, "Maya is staying with us until the end of June");
});

test("a short message brings the user message before it", () => {
  const text = recall([
    user(subject),
    assistant("That sounds nice. How did it go?"),
    user("what about her?"),
  ]);
  assert.equal(text, `${subject}\nwhat about her?`);
});

test("only the user's messages count, not Sage's replies", () => {
  const text = recall([
    user(subject),
    assistant("Maya sounds close to you. Tell me more about the move."),
    user("ok"),
  ]);
  assert.equal(text, `${subject}\nok`);
  assert.equal(text.includes("sounds close"), false);
});

test("five words is short and six is not", () => {
  const five = recall([
    user(subject),
    assistant("Go on."),
    user("and then what happened next"),
  ]);
  assert.equal(five, `${subject}\nand then what happened next`);
  const six = recall([
    user(subject),
    assistant("Go on."),
    user("and then what happened next time"),
  ]);
  assert.equal(six, "and then what happened next time");
});

test("a short first message has nothing before it to add", () => {
  assert.equal(recall([user("hi")]), "hi");
});

test("a long older message keeps its end, and the whole text stays about 1,000 characters", () => {
  const older = `${"first sentence. ".repeat(200)}the last thing I said before`;
  const text = recall([user(older), assistant("Hm."), user("why?")]);
  assert.ok(text.length <= 1000, `length ${text.length}`);
  assert.ok(text.endsWith("the last thing I said before\nwhy?"));
  assert.ok(text.length > 900);
});

test("a long newest message is cut and nothing is added to it", () => {
  const long = "word ".repeat(600);
  const text = recall([user(subject), assistant("Go on."), user(long)]);
  assert.ok(text.length <= 1000);
  assert.equal(text.includes("Maya"), false);
  assert.ok(text.startsWith("word word"));
});

test("a cut never splits an emoji", () => {
  const older = "🎉".repeat(700);
  const text = recall([user(older), assistant("Hm."), user("why?")]);
  assert.ok(text.length <= 1000);
  // A lone surrogate would make the request body invalid text.
  assert.equal(roundTrip(text), text);
  const long = recall([user("🎉".repeat(700))]);
  assert.equal(roundTrip(long), long);
  assert.ok(long.length <= 1000);
});

test("message content in parts is read, and other roles and empty text are skipped", () => {
  const text = recall([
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
  assert.equal(text, "I walked the creek trail\nand then?");
});

test("the turn's own input is used when the conversation has no user message", () => {
  assert.equal(
    recallText({ messages: [], turn: { input: "How is Maya?" } }),
    "How is Maya?"
  );
  assert.equal(
    recallText({
      messages: undefined,
      turn: { input: [user("How is Maya?")] },
    }),
    "How is Maya?"
  );
  assert.equal(recallText({ messages: [], turn: { input: [] } }), "");
  assert.equal(recallText({ messages: [], turn: { input: undefined } }), "");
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
  assert.equal(
    recall([checkpoint, summary, followUp], [followUp]),
    "what about her?"
  );

  const continuation = {
    content: "Continue.",
    kind: "execution.continuation",
    role: "user",
  };
  const subjectMessage = { content: subject, kind: "user", role: "user" };
  assert.equal(
    recall(
      [
        subjectMessage,
        assistant("Go on."),
        continuation,
        assistant("Hm."),
        followUp,
      ],
      [followUp]
    ),
    `${subject}\nwhat about her?`
  );
});
