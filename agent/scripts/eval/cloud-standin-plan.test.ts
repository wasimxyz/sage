import assert from "node:assert/strict";
import test from "node:test";

import {
  planChatAnswer,
  planChatPrompt,
  planEffort,
} from "./cloud-standin-plan.ts";

test("thinking off runs at low effort, and anything else at the model's own", () => {
  assert.equal(planEffort(false), "low");
  assert.equal(planEffort("false"), "low");
  assert.equal(planEffort(true), undefined);
  assert.equal(planEffort(undefined), undefined);
});

test("without tools, the answer is a reply, and the rules name no tools", () => {
  const prompt = planChatPrompt(
    [
      { content: "First.", role: "system" },
      { content: "Hello", role: "user" },
      { content: "Second.", role: "system" },
    ],
    undefined
  );
  assert.ok(prompt.system.startsWith("First.\n\nSecond.\n\n# How to answer"));
  assert.equal(prompt.system.includes("## Tools"), false);
  assert.equal(prompt.system.includes("No such tool available"), false);
  assert.deepEqual(prompt.schema.required, ["reply"]);
  assert.deepEqual(prompt.toolNames, []);
  assert.equal(
    prompt.user,
    "<transcript>\n<user>\nHello\n</user>\n</transcript>"
  );
});

test("a tool's description and schema go in the rules, and only its name may be called", () => {
  const parameters = {
    properties: { query: { type: "string" } },
    required: ["query"],
    type: "object",
  };
  const prompt = planChatPrompt(
    [{ content: "Hi", role: "user" }],
    [
      {
        function: {
          description: "Search.",
          name: "search_journal",
          parameters,
        },
        type: "function",
      },
      { function: { description: "No name." }, type: "function" },
    ]
  );
  assert.ok(
    prompt.system.includes(
      `### search_journal\nSearch.\nArguments, as a JSON schema: ${JSON.stringify(parameters)}`
    )
  );
  assert.deepEqual(prompt.toolNames, ["search_journal"]);
  assert.deepEqual(prompt.schema.required, []);
  // Haiku 5.5 calls a tool directly without this, and then says it is broken.
  assert.ok(prompt.system.includes("not functions you can call here"));
  assert.ok(prompt.system.includes('"No such tool available"'));
});

test("the answer keeps the reply and the calls to offered tools", () => {
  assert.deepEqual(
    planChatAnswer(
      {
        reply: "Looking.",
        toolCalls: [
          { arguments: { query: "x" }, name: "search_journal" },
          { arguments: "not an object", name: "search_journal" },
          { arguments: {}, name: "delete_all" },
          "junk",
        ],
      },
      ["search_journal"]
    ),
    {
      content: "Looking.",
      toolCalls: [
        { arguments: { query: "x" }, name: "search_journal" },
        { arguments: {}, name: "search_journal" },
      ],
    }
  );
  assert.deepEqual(planChatAnswer(undefined, []), {
    content: "",
    toolCalls: [],
  });
});
