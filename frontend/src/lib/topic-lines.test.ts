import assert from "node:assert/strict";
import test from "node:test";

import type { TopicLine, TopicLineSource } from "../bridge.ts";
import {
  goneSourceLabel,
  latestSaidOn,
  lineLabel,
  lineMeta,
  sourceCountLabel,
  sourceHref,
  sourcesShownFirst,
  sourceTitle,
  sourceTypeLabel,
  splitLines,
  visibleSources,
} from "./topic-lines.ts";

function source(
  input: Partial<TopicLineSource> & { id: number }
): TopicLineSource {
  return {
    saidOn: "2026-03-10",
    title: "Moving day",
    type: "entry",
    ...input,
  };
}

function line(input: Partial<TopicLine> & { id: number }): TopicLine {
  return {
    edited: false,
    hidden: false,
    origin: "dream",
    pinned: false,
    sourceCount: 0,
    sources: [],
    suggested: false,
    text: "Priya is moving to Austin in June.",
    ...input,
  };
}

test("splitLines keeps hidden lines apart and the order of each list", () => {
  const { hidden, visible } = splitLines([
    line({ id: 3 }),
    line({ hidden: true, id: 2 }),
    line({ id: 1 }),
    line({ hidden: true, id: 0 }),
  ]);
  assert.deepEqual(
    visible.map((item) => item.id),
    [3, 1]
  );
  assert.deepEqual(
    hidden.map((item) => item.id),
    [2, 0]
  );
});

test("latestSaidOn is the newest day, whatever the order", () => {
  assert.equal(
    latestSaidOn([
      source({ id: 1, saidOn: "2026-01-05" }),
      source({ id: 2, saidOn: "2026-03-10" }),
      source({ id: 3, saidOn: "2025-12-31" }),
    ]),
    "2026-03-10"
  );
  assert.equal(latestSaidOn([]), null);
});

test("lineMeta gives the newest day it was written and the count of sources", () => {
  assert.equal(
    lineMeta(
      line({
        id: 1,
        sourceCount: 3,
        sources: [
          source({ id: 1, saidOn: "2026-03-10" }),
          source({ id: 2, saidOn: "2026-02-01" }),
        ],
      })
    ),
    "Written March 10, 2026 · 3 sources"
  );
  assert.equal(
    lineMeta(line({ id: 1, sourceCount: 1, sources: [source({ id: 1 })] })),
    "Written March 10, 2026 · 1 source"
  );
});

test("lineMeta says who wrote a line you added or edited", () => {
  assert.equal(
    lineMeta(line({ id: 1, origin: "user", pinned: true })),
    "You wrote this"
  );
  assert.equal(
    lineMeta(
      line({
        edited: true,
        id: 1,
        pinned: true,
        sourceCount: 1,
        sources: [source({ id: 1 })],
      })
    ),
    "Edited by you · Written March 10, 2026 · 1 source"
  );
});

test("lineMeta does not say Edited by you for a line you only added", () => {
  // Add on About you pins a suggestion and leaves its words as they were.
  assert.equal(
    lineMeta(
      line({
        id: 1,
        pinned: true,
        sourceCount: 1,
        sources: [source({ id: 1 })],
      })
    ),
    "Written March 10, 2026 · 1 source"
  );
});

test("sourceCountLabel says one and many", () => {
  assert.equal(sourceCountLabel(1), "1 source");
  assert.equal(sourceCountLabel(4), "4 sources");
});

test("sourceHref opens the entry or the chat by its address", () => {
  assert.equal(sourceHref({ id: 12, type: "entry" }), "#/journal/12");
  assert.equal(sourceHref({ id: 4, type: "chat" }), "#/chat/4");
});

test("a source with no title reads as gone, with no link to show", () => {
  assert.equal(
    sourceTitle(source({ id: 1, title: "  Moving\n day " })),
    "Moving day"
  );
  assert.equal(sourceTitle(source({ id: 1, title: "" })), "");
  assert.equal(goneSourceLabel("entry"), "an entry that is gone");
  assert.equal(goneSourceLabel("chat"), "a chat that is gone");
  assert.equal(sourceTypeLabel("entry"), "entry");
  assert.equal(sourceTypeLabel("chat"), "chat");
});

test("visibleSources folds a long list to the first few and counts the rest", () => {
  const sources = [1, 2, 3, 4].map((id) => source({ id }));
  const folded = visibleSources({ sourceCount: 4, sources }, false);
  assert.equal(folded.shown.length, sourcesShownFirst);
  assert.equal(folded.canExpand, true);
  assert.equal(folded.unlisted, 0);
  const open = visibleSources({ sourceCount: 4, sources }, true);
  assert.equal(open.shown.length, 4);
});

test("visibleSources has nothing to expand for a short list", () => {
  const sources = [source({ id: 1 }), source({ id: 2 })];
  const view = visibleSources({ sourceCount: 2, sources }, false);
  assert.equal(view.canExpand, false);
  assert.equal(view.shown.length, 2);
});

test("visibleSources counts the sources the native side did not list", () => {
  const sources = Array.from({ length: 20 }, (_, index) =>
    source({ id: index + 1 })
  );
  assert.equal(visibleSources({ sourceCount: 27, sources }, true).unlisted, 7);
  assert.equal(visibleSources({ sourceCount: 20, sources }, true).unlisted, 0);
});

test("lineLabel shortens a long line for a button's name", () => {
  assert.equal(lineLabel("Lives in Austin"), "Lives in Austin");
  const long = lineLabel("a".repeat(100));
  assert.equal(long.length, 49);
  assert.ok(long.endsWith("…"));
});
