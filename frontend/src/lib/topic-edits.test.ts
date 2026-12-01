import assert from "node:assert/strict";
import test from "node:test";

import {
  addLinePayload,
  collapseText,
  editLinePayload,
  hideLinePayload,
  lineProblem,
  maxLineBytes,
  maxNameBytes,
  maxNoteBytes,
  maxOtherNames,
  nameProblem,
  newTopicPayload,
  noteIsTooLong,
  notePayload,
  otherNamesPayload,
  otherNamesProblem,
  otherNamesText,
  parseOtherNames,
  pinLinePayload,
  pinPayload,
  renamePayload,
  showLinePayload,
  showTopicPayload,
  unpinLinePayload,
} from "./topic-edits.ts";

test("collapseText turns runs of spaces and line breaks into one space", () => {
  assert.equal(
    collapseText("  Moved   to\nAustin\r\n in June  "),
    "Moved to Austin in June"
  );
  assert.equal(collapseText("   "), "");
});

test("addLinePayload adds one clean line to the topic", () => {
  assert.deepEqual(addLinePayload(7, "  Lives   in Austin "), {
    addLines: ["Lives in Austin"],
    id: 7,
  });
});

test("addLinePayload on About you sends the lines and nothing else", () => {
  assert.deepEqual(addLinePayload(0, "I run on weekdays"), {
    addLines: ["I run on weekdays"],
    id: 0,
  });
});

test("addLinePayload refuses an empty line and one over the byte limit", () => {
  assert.equal(addLinePayload(7, "   \n "), null);
  assert.notEqual(addLinePayload(7, "a".repeat(maxLineBytes)), null);
  assert.equal(addLinePayload(7, "a".repeat(maxLineBytes + 1)), null);
});

test("the line limit counts bytes, not characters", () => {
  // Each é is two bytes.
  assert.equal(lineProblem("é".repeat(maxLineBytes / 2)), null);
  assert.equal(lineProblem("é".repeat(maxLineBytes / 2 + 1)), "too-long");
  assert.equal(lineProblem(""), "empty");
});

test("editLinePayload sends the new wording for the line", () => {
  assert.deepEqual(
    editLinePayload(
      7,
      { id: 41, text: "Lives in Boston" },
      "  Lives in   Austin "
    ),
    { id: 7, lineEdits: [{ id: 41, text: "Lives in Austin" }] }
  );
});

test("editLinePayload sends nothing for the same words, an empty line, or a long one", () => {
  const line = { id: 41, text: "Lives in Boston" };
  assert.equal(editLinePayload(7, line, "Lives in Boston"), null);
  assert.equal(editLinePayload(7, line, "  Lives   in Boston\n"), null);
  assert.equal(editLinePayload(7, line, "  "), null);
  assert.equal(editLinePayload(7, line, "a".repeat(maxLineBytes + 1)), null);
});

test("hideLinePayload and showLinePayload name only the line", () => {
  assert.deepEqual(hideLinePayload(7, 41), { hideLines: [41], id: 7 });
  assert.deepEqual(showLinePayload(7, 41), { id: 7, showLines: [41] });
});

test("notePayload sends the whole note, trimmed", () => {
  assert.deepEqual(notePayload(7, "  Call her on Sundays.\n"), {
    id: 7,
    note: "Call her on Sundays.",
  });
});

test("an empty note deletes it, and a note keeps its line breaks", () => {
  assert.deepEqual(notePayload(7, "   \n"), { id: 7, note: "" });
  assert.deepEqual(notePayload(0, "One\n\nTwo"), { id: 0, note: "One\n\nTwo" });
});

test("a note over the byte limit is refused", () => {
  assert.equal(noteIsTooLong("a".repeat(maxNoteBytes)), false);
  assert.equal(noteIsTooLong("a".repeat(maxNoteBytes + 1)), true);
  assert.equal(notePayload(7, "a".repeat(maxNoteBytes + 1)), null);
});

test("pinPayload and showTopicPayload change one flag", () => {
  assert.deepEqual(pinPayload(7, true), { id: 7, pinned: true });
  assert.deepEqual(pinPayload(7, false), { id: 7, pinned: false });
  assert.deepEqual(showTopicPayload(7), { hidden: false, id: 7 });
});

test("renamePayload sends the new name", () => {
  assert.deepEqual(renamePayload(7, "Mom", "  Mother  "), {
    id: 7,
    name: "Mother",
  });
});

test("a new case or spacing counts as a rename, the same name does not", () => {
  assert.deepEqual(renamePayload(7, "mom", "Mom"), { id: 7, name: "Mom" });
  assert.equal(renamePayload(7, "Mom", "Mom"), null);
  assert.equal(renamePayload(7, "Mom", "  Mom "), null);
});

test("renamePayload refuses an empty name and one over the byte limit", () => {
  assert.equal(renamePayload(7, "Mom", "  "), null);
  assert.equal(renamePayload(7, "Mom", "a".repeat(maxNameBytes + 1)), null);
  assert.equal(nameProblem("a".repeat(maxNameBytes)), null);
  assert.equal(nameProblem("a".repeat(maxNameBytes + 1)), "too-long");
  assert.equal(nameProblem(""), "empty");
});

test("parseOtherNames reads one name to a line", () => {
  assert.deepEqual(parseOtherNames("Mama\n  Mum  \r\n\nMother Dear", "Mom"), [
    "Mama",
    "Mum",
    "Mother Dear",
  ]);
});

test("parseOtherNames drops repeats and the topic's own name, ignoring case", () => {
  assert.deepEqual(parseOtherNames("mom\nMama\nMAMA\n mama ", "Mom"), ["Mama"]);
});

test("otherNamesText and parseOtherNames round-trip", () => {
  const names = ["Mama", "Mum"];
  assert.deepEqual(parseOtherNames(otherNamesText(names), "Mom"), names);
});

test("otherNamesPayload sends the whole list, and an empty list clears it", () => {
  assert.deepEqual(otherNamesPayload(7, ["Mama"], ["Mama", "Mum"]), {
    id: 7,
    otherNames: ["Mama", "Mum"],
  });
  assert.deepEqual(otherNamesPayload(7, ["Mama"], []), {
    id: 7,
    otherNames: [],
  });
});

test("otherNamesPayload sends nothing when the list is the same", () => {
  assert.equal(otherNamesPayload(7, ["Mama", "Mum"], ["Mama", "Mum"]), null);
  assert.equal(otherNamesPayload(7, [], []), null);
});

test("otherNamesPayload refuses too many names and one that is too long", () => {
  const many = Array.from({ length: maxOtherNames + 1 }, (_, i) => `Name ${i}`);
  assert.equal(otherNamesProblem(many), "too-many");
  assert.equal(otherNamesPayload(7, [], many), null);
  assert.equal(otherNamesProblem(many.slice(0, maxOtherNames)), null);
  const long = ["a".repeat(maxNameBytes + 1)];
  assert.equal(otherNamesProblem(long), "too-long");
  assert.equal(otherNamesPayload(7, [], long), null);
});

test("newTopicPayload makes a topic from a name and a kind, with no id", () => {
  assert.deepEqual(newTopicPayload("  Big   Sur ", "place"), {
    kind: "place",
    name: "Big Sur",
  });
  assert.equal(newTopicPayload("   ", "pet"), null);
  assert.equal(newTopicPayload("a".repeat(maxNameBytes + 1), "pet"), null);
});

test("pinLinePayload and unpinLinePayload name one line of a page", () => {
  assert.deepEqual(pinLinePayload(0, 4), { id: 0, pinLines: [4] });
  assert.deepEqual(unpinLinePayload(0, 4), { id: 0, unpinLines: [4] });
  assert.deepEqual(pinLinePayload(7, 2), { id: 7, pinLines: [2] });
  assert.deepEqual(unpinLinePayload(7, 2), { id: 7, unpinLines: [2] });
});
