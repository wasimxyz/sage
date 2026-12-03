import assert from "node:assert/strict";
import test from "node:test";

import { dropReplyDrafts, replyText } from "../agent/lib/reply-drafts.ts";

type TransformParams = NonNullable<typeof dropReplyDrafts.transformParams>;
type CallOptions = Parameters<TransformParams>[0]["params"];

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

test("a </think> inside a sentence is not a stray tag", () => {
  const mention =
    "Models close their thinking with </think> before they answer.";
  assert.equal(replyText(mention), mention);
  assert.equal(
    replyText(`A draft.\n</think>\n\n${mention}`),
    mention,
    "a stray tag before it still counts"
  );
});

test("dropReplyDrafts keeps only the reply in Sage's earlier replies", async () => {
  const draft = {
    text: "A draft.\n</think>\n\nThe reply.",
    type: "text" as const,
  };
  const params: CallOptions = {
    prompt: [
      { content: "You are Sage.", role: "system" },
      {
        content: [{ text: "Why write </think> here?", type: "text" }],
        role: "user",
      },
      {
        content: [
          { text: "Some thinking.</think>", type: "reasoning" },
          draft,
          {
            input: { query: "sleep" },
            toolCallId: "call-1",
            toolName: "search_journal",
            type: "tool-call",
          },
        ],
        role: "assistant",
      },
      {
        content: [{ text: "A reply with no tag.", type: "text" }],
        role: "assistant",
      },
    ],
  };
  const transformParams = dropReplyDrafts.transformParams as TransformParams;
  const result = await transformParams({
    model: {} as Parameters<TransformParams>[0]["model"],
    params,
    type: "stream",
  });
  assert.deepEqual(result.prompt, [
    { content: "You are Sage.", role: "system" },
    {
      content: [{ text: "Why write </think> here?", type: "text" }],
      role: "user",
    },
    {
      content: [
        { text: "Some thinking.</think>", type: "reasoning" },
        { text: "The reply.", type: "text" },
        {
          input: { query: "sleep" },
          toolCallId: "call-1",
          toolName: "search_journal",
          type: "tool-call",
        },
      ],
      role: "assistant",
    },
    {
      content: [{ text: "A reply with no tag.", type: "text" }],
      role: "assistant",
    },
  ]);
  // The prompt eve passed in is left alone.
  assert.equal(draft.text, "A draft.\n</think>\n\nThe reply.");
});
