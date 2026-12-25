import assert from "node:assert/strict";
import test from "node:test";

import type { EveMessagePart, EveToolPart } from "eve/client";

import { assistantRuns } from "./assistant-runs.ts";
import {
  liveToolGroupTitle,
  readCount,
  toolGroupTitle,
} from "./tool-group-title.ts";

function call(
  name: string,
  callId: string,
  input: unknown = {},
  state: "cancelled" | "completed" | "failed" | "running" = "completed"
): EveToolPart {
  const base = {
    callId,
    input,
    kind: "tool",
    label: name,
    name,
    stepIndex: 0,
    type: "tool",
  } as const;
  if (state === "failed") {
    return { ...base, error: { code: "tool_failed", message: "No." }, state };
  }
  return { ...base, output: state === "completed" ? {} : undefined, state };
}

const search = (id: string, state?: "cancelled" | "failed" | "running") =>
  call("search_journal", id, { query: id }, state);
const read = (
  id: string,
  entry: number,
  state?: "cancelled" | "failed" | "running"
) => call("get_journal_entry", id, { id: `entry-${entry}` }, state);

test("one phrase per tool, in the order the tools were first called", () => {
  assert.deepEqual(
    toolGroupTitle([
      search("s"),
      read("a", 1),
      call("search_chats", "c"),
      read("b", 2),
      call("get_chat", "d", { id: "chat-3" }),
      call("facts__search_memories", "m"),
    ]),
    {
      state: "completed",
      title:
        "Searched journal, read 2 entries, searched chats, read 1 past chat, searched memories",
    }
  );
});

test("a tool called more than once counts its calls", () => {
  assert.equal(
    toolGroupTitle([search("s"), search("t"), call("weather", "w")]).title,
    "Searched journal 2 times, used weather"
  );
});

test("an entry read twice counts once", () => {
  assert.equal(
    toolGroupTitle([search("s"), read("a", 1), read("b", 1)]).title,
    "Searched journal, read 1 entry"
  );
});

test("the parts of a long entry count as one entry", () => {
  const parts = [
    read("a", 1),
    call("get_journal_entry", "b", { id: "entry-1", part: 2 }),
    call("get_journal_entry", "c", { id: "entry-1", part: 3 }),
    read("d", 2),
  ];
  assert.equal(toolGroupTitle(parts).title, "Read 2 entries");
  assert.equal(readCount(parts), 2);
});

test("a call still running shimmers its tool's phrase", () => {
  assert.deepEqual(
    toolGroupTitle([search("s"), read("a", 1), read("b", 2, "running")]),
    { state: "running", title: "Searched journal, reading 2 entries…" }
  );
});

test("failed calls count like any other and show no failure", () => {
  assert.deepEqual(
    toolGroupTitle([search("s"), read("a", 1), read("b", 2, "failed")]),
    { state: "completed", title: "Searched journal, read 2 entries" }
  );
  assert.deepEqual(
    toolGroupTitle([search("s", "failed"), search("t", "failed")]),
    { state: "completed", title: "Searched journal 2 times" }
  );
});

test("a call you stopped reads as unfinished", () => {
  assert.deepEqual(toolGroupTitle([search("s"), read("a", 1, "cancelled")]), {
    state: "cancelled",
    title: "Searched journal, reading 1 entry",
  });
});

const liveTitle = (parts: EveMessagePart[]) =>
  liveToolGroupTitle(assistantRuns(parts));

test("a live group's title is its last call while it runs", () => {
  assert.equal(
    liveTitle([read("a", 1), search("sad", "running")]),
    "Searching journal for “sad”…"
  );
  assert.equal(
    liveTitle([
      search("s"),
      call("search_chats", "c", { query: "Jason" }, "running"),
    ]),
    "Searching chats for “Jason”…"
  );
  assert.equal(
    liveTitle([
      search("s"),
      call("facts__search_memories", "m", {}, "running"),
    ]),
    "Searching memories…"
  );
});

test("a live group's title counts its last run of reads", () => {
  assert.equal(
    liveTitle([search("s"), read("a", 1), read("b", 2, "running")]),
    "Reading 2 entries…"
  );
  assert.equal(liveTitle([search("s"), read("a", 1)]), "Read 1 entry");
});

test("a live group says it is thinking while its thinking streams", () => {
  assert.equal(
    liveTitle([
      search("s"),
      read("a", 1),
      { state: "streaming", stepIndex: 1, text: "Hmm", type: "reasoning" },
    ]),
    "Thinking…"
  );
  assert.equal(
    liveTitle([
      search("s"),
      read("a", 1),
      { state: "done", stepIndex: 1, text: "Done.", type: "reasoning" },
    ]),
    "Read 1 entry"
  );
});
