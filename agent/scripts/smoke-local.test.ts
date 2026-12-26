import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  allowedBridgeCommands,
  answeredChatCalls,
  chatModel,
  isStage,
  journalFileHolds,
  localDay,
  repeatSafeCommands,
  rowIds,
  speechLibraryResult,
} from "./smoke-local.ts";

test("only the stages the script runs are stages", () => {
  for (const stage of ["first", "relaunch", "recovered", "content"]) {
    assert.ok(isStage(stage));
  }
  assert.ok(!isStage("second"));
  assert.ok(!isStage(undefined));
});

test("only commands that change nothing when repeated are sent again", () => {
  for (const command of repeatSafeCommands) {
    assert.ok(allowedBridgeCommands.includes(command), command);
  }
  for (const command of [
    "chat.request",
    "dream.start",
    "encryption.enable",
    "lock.setPassword",
    "lock.unlock",
  ] as const) {
    assert.ok(allowedBridgeCommands.includes(command), command);
    assert.ok(!repeatSafeCommands.has(command), command);
  }
});

test("the Chat message uses the model a new chat falls back to", () => {
  const agent = readFileSync(
    new URL("../agent/agent.ts", import.meta.url),
    "utf8"
  );
  assert.ok(
    agent.includes(`process.env.OLLAMA_MODEL ?? "${chatModel}"`),
    "agent/agent/agent.ts falls back to another model"
  );
});

test("only an answered /api/chat counts as a reply", () => {
  const line = (status: number, method: string, path: string) =>
    `[GIN] 2026/12/25 - 20:14:03 | ${status} |  4.123456s |       127.0.0.1 | ${method}     "${path}"`;
  const log = [
    'time=2026-12-25T20:14:00.000-05:00 level=INFO msg="POST /api/chat 200"',
    line(200, "GET", "/api/version"),
    line(200, "POST", "/api/embed"),
    line(404, "POST", "/api/chat"),
    line(500, "POST", "/api/chat"),
    line(200, "POST", "/api/chat"),
    line(200, "POST", "/api/chat"),
    "",
  ].join("\n");
  assert.equal(answeredChatCalls(log), 2);
  assert.equal(answeredChatCalls(""), 0);
});

test("a speech library that did not load is told apart from an older Mac", () => {
  assert.equal(speechLibraryResult(true, null), "loaded");
  assert.equal(speechLibraryResult(false, "engine_missing"), "missing");
  assert.equal(speechLibraryResult(false, "unsupported_os"), "unsupported");
  // The library answered this one itself.
  assert.equal(speechLibraryResult(false, "no_english"), "loaded");
});

test("text is found in the journal's file and in its write-ahead log", () => {
  const journal = mkdtempSync(join(tmpdir(), "sage-smoke-test-"));
  try {
    assert.ok(!journalFileHolds(journal, "late ferry"));
    writeFileSync(join(journal, "app.db"), Buffer.from([0, 255, 1]));
    assert.ok(!journalFileHolds(journal, "late ferry"));
    writeFileSync(join(journal, "app.db-wal"), "\u0000a late ferry\u0000");
    assert.ok(journalFileHolds(journal, "late ferry"));
    rmSync(join(journal, "app.db-wal"));
    writeFileSync(join(journal, "app.db"), "\u0000a late ferry\u0000");
    assert.ok(journalFileHolds(journal, "late ferry"));
  } finally {
    rmSync(journal, { force: true, recursive: true });
  }
});

test("a list answer gives its ids, and anything else is refused", () => {
  assert.deepEqual(rowIds([{ id: 3, title: "a" }, { id: 1 }]), [3, 1]);
  assert.deepEqual(rowIds([]), []);
  assert.throws(() => rowIds(undefined), {
    message: "Sage's answer has no list in it.",
  });
  assert.throws(() => rowIds([{ title: "a" }]), {
    message: "Sage's answer has a row with no id.",
  });
});

test("an entry's date is the day on this Mac", () => {
  assert.equal(localDay(new Date(2026, 0, 5, 23, 59)), "2026-01-05");
  assert.equal(localDay(new Date(2026, 11, 25, 0, 0)), "2026-12-25");
});
