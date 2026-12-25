import assert from "node:assert/strict";
import test from "node:test";

import { entryPart, splitBody } from "../agent/lib/entry-parts.ts";

// eve's limit on one tool result, `DEFAULT_TOOL_OUTPUT_MAX_BYTES`.
const eveLimit = 48_000;
const onlyOnePart = /only one part/u;
const partRange = /3 parts\. Pass a part from 1 to 3/u;

interface Part {
  body: string;
  note: string;
  part: number;
  parts: number;
}

function entryWith(body: string) {
  return {
    body,
    bodyFormat: "markdown",
    date: "2026-12-01",
    id: "entry-12",
    title: "A long one",
  };
}

function readAll(body: string): Part[] {
  const first = entryPart(entryWith(body)) as Part;
  return Array.from(
    { length: first.parts },
    (_, index) => entryPart(entryWith(body), index + 1) as Part
  );
}

test("an entry that fits comes back as it is", () => {
  const entry = entryWith("We swam in the lake.\n");
  assert.equal(entryPart(entry), entry);
  assert.equal(entryPart(entry, 1), entry);
  assert.throws(() => entryPart(entry, 2), onlyOnePart);
});

test("a long entry comes in parts that fit eve's limit and lose nothing", () => {
  const bodies = [
    "We walked by the lake and talked. ".repeat(3000),
    "Она сказала, что всё будет хорошо.\n".repeat(1500),
    '"Quoted"\\\n\t'.repeat(9000),
    "🏊".repeat(30_000),
    "x".repeat(100_000),
    "\u0001".repeat(20_000),
  ];
  for (const body of bodies) {
    const parts = readAll(body);
    assert.ok(parts.length > 1);
    assert.equal(parts.map((part) => part.body).join(""), body);
    for (const part of parts) {
      assert.ok(Buffer.byteLength(JSON.stringify(part)) < eveLimit);
    }
  }
});

test("a part ends at a line, or at a word when no line is near", () => {
  // A line break takes two bytes in JSON, so each line takes ten.
  assert.deepEqual(splitBody("we swam.\n".repeat(6), 45), [
    "we swam.\n".repeat(4),
    "we swam.\n".repeat(2),
  ]);
  assert.deepEqual(splitBody("one two three four five", 12), [
    "one two ",
    "three four ",
    "five",
  ]);
});

test("each part says how to read the next, and the last says it is the end", () => {
  const [first, second, third] = readAll("Lake days. ".repeat(10_000));
  assert.equal(first?.parts, 3);
  assert.equal(first?.part, 1);
  assert.equal(
    first?.note,
    "This is part 1 of 3 of a long entry. To read on, call get_journal_entry with the same id and part 2."
  );
  assert.equal(second?.part, 2);
  assert.equal(third?.note, "This is part 3 of 3, the end of a long entry.");
  assert.throws(
    () => entryPart(entryWith("Lake days. ".repeat(10_000)), 4),
    partRange
  );
});

test("an answer that is not an entry comes back as it is", () => {
  assert.equal(entryPart(null), null);
  assert.deepEqual(entryPart({ error: "no" }), { error: "no" });
});
