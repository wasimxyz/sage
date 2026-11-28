import assert from "node:assert/strict";
import test from "node:test";

import type { EveMessagePart, EveToolPart } from "eve/client";

import {
  assistantRuns,
  groupToolRuns,
  toolRunParts,
  toolRunsThinking,
} from "./assistant-runs.ts";

function tool(name: string, id: string): EveToolPart {
  return {
    callId: id,
    input: {},
    kind: "tool",
    label: name,
    name,
    output: {},
    state: "completed",
    stepIndex: 0,
    type: "tool",
  };
}

const read = (id: string) => tool("get_journal_entry", id);
const search = (id: string) => tool("search_journal", id);
const thinking = (text: string): EveMessagePart => ({
  state: "done",
  text,
  type: "reasoning",
});
const reply: EveMessagePart = { state: "done", text: "Here.", type: "text" };

function kinds(parts: readonly EveMessagePart[]): string[] {
  return assistantRuns(parts).map((run) => run.kind);
}

test("reads with nothing between them become one run", () => {
  const runs = assistantRuns([read("a"), read("b"), read("c")]);
  assert.equal(runs.length, 1);
  const [run] = runs;
  assert.equal(run?.kind, "reads");
  assert.deepEqual(
    run?.kind === "reads" ? run.parts.map((part) => part.callId) : [],
    ["a", "b", "c"]
  );
});

test("a single read is a run of one", () => {
  assert.deepEqual(kinds([read("a")]), ["reads"]);
});

test("thinking or text between reads starts a new run", () => {
  assert.deepEqual(kinds([read("a"), thinking("Hmm."), read("b")]), [
    "reads",
    "reasoning",
    "reads",
  ]);
  assert.deepEqual(kinds([read("a"), reply, read("b")]), [
    "reads",
    "part",
    "reads",
  ]);
});

test("another tool between reads starts a new run", () => {
  assert.deepEqual(kinds([read("a"), search("s"), read("b")]), [
    "reads",
    "part",
    "reads",
  ]);
});

test("parts that show nothing do not split a run of reads", () => {
  assert.deepEqual(
    kinds([
      read("a"),
      { state: "done", text: "  ", type: "reasoning" },
      { state: "done", text: "", type: "text" },
      read("b"),
    ]),
    ["reads"]
  );
});

test("consecutive thinking parts become one run", () => {
  const runs = assistantRuns([thinking("One."), thinking("Two.")]);
  assert.equal(runs.length, 1);
  const [run] = runs;
  assert.deepEqual(run?.kind === "reasoning" ? run.texts : [], [
    "One.",
    "Two.",
  ]);
});

test("a thinking run keeps its parts' ids", () => {
  const [run] = assistantRuns([
    { ...thinking("One."), id: "run_1.0" },
    thinking("No id."),
    { ...thinking("Two."), id: "run_1.2" },
  ]);
  assert.deepEqual(run?.kind === "reasoning" ? run.ids : [], [
    "run_1.0",
    "run_1.2",
  ]);
});

test("a thinking run follows its last part while it streams", () => {
  const [run] = assistantRuns([
    thinking("One."),
    { state: "streaming", text: "Two.", type: "reasoning" },
  ]);
  assert.equal(run?.kind === "reasoning" && run.streaming, true);
});

test("a new model step between thinking parts ends the thinking run", () => {
  assert.deepEqual(
    kinds([thinking("One."), { ...thinking("Two."), stepIndex: 1 }]),
    ["reasoning", "reasoning"]
  );
});

test("a search and a reply each keep their own run, in order", () => {
  const runs = assistantRuns([thinking("Hmm."), search("s"), reply]);
  assert.deepEqual(
    runs.map((run) => run.kind),
    ["reasoning", "part", "part"]
  );
  assert.deepEqual(
    runs.map((run) => (run.kind === "part" ? run.index : -1)),
    [-1, 1, 2]
  );
});

test("reads of past chats group apart from reads of entries", () => {
  const readChat = (id: string) => tool("get_chat", id);
  const runs = assistantRuns([readChat("a"), readChat("b"), read("c")]);
  assert.deepEqual(
    runs.map((run) =>
      run.kind === "reads"
        ? `${run.toolName}:${run.parts.map((part) => part.callId).join(",")}`
        : run.kind
    ),
    ["get_chat:a,b", "get_journal_entry:c"]
  );
});

function rowShape(parts: readonly EveMessagePart[]): unknown[] {
  return groupToolRuns(assistantRuns(parts)).map((row) =>
    row.kind === "tools" ? row.runs.map((run) => run.kind) : row.kind
  );
}

test("tool rows one after the other fold into one group", () => {
  assert.deepEqual(rowShape([search("s"), read("a"), read("b")]), [
    ["part", "reads"],
  ]);
});

test("a lone tool row, or one run of reads, is not a group", () => {
  assert.deepEqual(rowShape([search("s"), reply]), ["part", "part"]);
  assert.deepEqual(rowShape([read("a"), read("b"), reply]), ["reads", "part"]);
});

test("thinking before, between, and after tool rows joins the group", () => {
  assert.deepEqual(
    rowShape([
      thinking("First."),
      search("s"),
      { ...thinking("Then."), stepIndex: 1 },
      read("a"),
      { ...thinking("Almost."), stepIndex: 2 },
      { ...thinking("Done."), stepIndex: 3 },
      reply,
    ]),
    [
      ["reasoning", "part", "reasoning", "reads", "reasoning", "reasoning"],
      "part",
    ]
  );
});

test("thinking that still streams joins the group", () => {
  const parts: EveMessagePart[] = [
    search("s"),
    read("a"),
    { ...thinking("Done."), stepIndex: 1 },
    { state: "streaming", stepIndex: 2, text: "Hmm", type: "reasoning" },
  ];
  assert.deepEqual(rowShape(parts), [
    ["part", "reads", "reasoning", "reasoning"],
  ]);
  const [row] = groupToolRuns(assistantRuns(parts));
  assert.equal(row?.kind === "tools" && toolRunsThinking(row.runs), true);
});

test("a group whose thinking is done is not thinking", () => {
  const [row] = groupToolRuns(
    assistantRuns([search("s"), read("a"), thinking("Done.")])
  );
  assert.equal(row?.kind === "tools" && toolRunsThinking(row.runs), false);
});

test("thinking after a lone tool row starts a group", () => {
  assert.deepEqual(rowShape([search("s"), thinking("Done."), reply]), [
    ["part", "reasoning"],
    "part",
  ]);
  assert.deepEqual(
    rowShape([
      read("a"),
      { state: "streaming", stepIndex: 1, text: "Hmm", type: "reasoning" },
    ]),
    [["reads", "reasoning"]]
  );
});

test("text between tool rows ends the group", () => {
  assert.deepEqual(
    rowShape([search("s"), read("a"), reply, search("t"), read("b")]),
    [["part", "reads"], "part", ["part", "reads"]]
  );
  assert.deepEqual(rowShape([search("s"), reply, search("t")]), [
    "part",
    "part",
    "part",
  ]);
});

test("a group lists its calls in order", () => {
  const [row] = groupToolRuns(
    assistantRuns([search("s"), thinking("Hmm."), read("a"), read("b")])
  );
  assert.deepEqual(
    row?.kind === "tools"
      ? toolRunParts(row.runs).map((part) => part.callId)
      : [],
    ["s", "a", "b"]
  );
});

test("a step's thinking comes before the rest of its step", () => {
  const step0 = (text: string): EveMessagePart => ({
    ...thinking(text),
    stepIndex: 0,
  });
  assert.deepEqual(kinds([search("s"), step0("Looked.")]), [
    "reasoning",
    "part",
  ]);
  const runs = assistantRuns([
    { state: "done", stepIndex: 0, text: "Let me look.", type: "text" },
    search("s"),
    step0("Looked."),
  ]);
  assert.deepEqual(
    runs.map((run) => (run.kind === "part" ? run.part.type : run.kind)),
    ["reasoning", "text", "tool"]
  );
});

test("a later step's thinking stays after the step before it", () => {
  assert.deepEqual(
    kinds([search("s"), { ...thinking("Next."), stepIndex: 1 }]),
    ["part", "reasoning"]
  );
});

test("thinking with no tool row next to it is not a group", () => {
  assert.deepEqual(rowShape([thinking("Hmm."), reply]), ["reasoning", "part"]);
});
