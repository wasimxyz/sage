import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  addLine,
  addTopic,
  memoryDb,
} from "../../evals/lib/memory-fixtures.ts";
import {
  ABOUT_PINS_FILE,
  aboutSuggestionIds,
  type BridgeSend,
  PIN_CHUNK,
  pinAboutYou,
  pinAllSuggestions,
} from "./about.ts";

const refusedPattern = /Memories are off/u;

/** A database with About you suggestions, and lines that are not suggestions. */
function suggestionsDb(count: number): string {
  const { db, path } = memoryDb("sage-about-");
  addTopic(db, { id: 1, mentions: 3, name: "Mia" });
  addLine(db, { id: 1, text: "A line on Mia's page.", topicId: 1 });
  addLine(db, { id: 2, origin: "user", text: "I added this.", topicId: null });
  addLine(db, {
    id: 3,
    pinned: true,
    text: "Added already.",
    topicId: null,
  });
  addLine(db, { hidden: true, id: 4, text: "Hidden.", topicId: null });
  for (let n = 0; n < count; n += 1) {
    addLine(db, { id: 10 + n, text: `Suggestion ${n + 1}.`, topicId: null });
  }
  db.close();
  return path;
}

interface Sent {
  command: string;
  id: string;
  payload: Record<string, unknown>;
}

function recordingSend(answer: Record<string, unknown> = { id: 0, ok: true }) {
  const sent: Sent[] = [];
  const send: BridgeSend = (command, payload, id) => {
    sent.push({ command, id, payload });
    return answer;
  };
  return { send, sent };
}

test("aboutSuggestionIds lists Dream's About you lines not yet added or hidden", () => {
  assert.deepEqual(aboutSuggestionIds(suggestionsDb(2)), [10, 11]);
});

test("pinAboutYou sends memory.topicSave for About you, in chunks", () => {
  const ids = Array.from({ length: PIN_CHUNK * 2 + 5 }, (_, n) => n + 1);
  const { send, sent } = recordingSend();
  pinAboutYou("/nowhere", ids, send);
  assert.deepEqual(
    sent.map((call) => (call.payload.pinLines as number[]).length),
    [PIN_CHUNK, PIN_CHUNK, 5]
  );
  for (const call of sent) {
    assert.equal(call.command, "memory.topicSave");
    assert.equal(call.payload.id, 0);
  }
  assert.deepEqual(
    sent.flatMap((call) => call.payload.pinLines),
    ids
  );
  // Each chunk has its own request id.
  assert.equal(new Set(sent.map((call) => call.id)).size, 3);
  // The store runs at most 64 statements in one write.
  assert.ok(PIN_CHUNK <= 64);
});

test("pinAboutYou sends nothing when there is nothing to add", () => {
  const { send, sent } = recordingSend();
  pinAboutYou("/nowhere", [], send);
  assert.deepEqual(sent, []);
});

test("pinAboutYou throws when Sage refuses", () => {
  const { send } = recordingSend({
    error: { message: "Memories are off." },
    ok: false,
  });
  assert.throws(() => pinAboutYou("/nowhere", [1], send), refusedPattern);
});

test("pinAllSuggestions pins every suggestion and lists them in about-pins.json", () => {
  const dbPath = suggestionsDb(3);
  const outFile = join(
    mkdtempSync(join(tmpdir(), "sage-about-out-")),
    ABOUT_PINS_FILE
  );
  const { send, sent } = recordingSend();
  const ids = pinAllSuggestions({
    automationCwd: "/nowhere",
    dbPath,
    outFile,
    send,
  });
  assert.deepEqual(ids, [10, 11, 12]);
  assert.deepEqual(sent[0].payload, { id: 0, pinLines: [10, 11, 12] });
  assert.deepEqual(JSON.parse(readFileSync(outFile, "utf8")), {
    pinned: [10, 11, 12],
  });
});
