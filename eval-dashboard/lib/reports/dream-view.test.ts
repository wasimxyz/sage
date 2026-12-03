import assert from "node:assert/strict";
import test from "node:test";

import {
  claimCountText,
  dreamGroups,
  dreamKindLabel,
  dreamStats,
  dreamView,
  dreamViewHref,
  filterDreamGroups,
  gradedFromCache,
  highlightClaims,
  parseDreamQuery,
  writtenWithClaims,
} from "./dream-view.ts";
import { parseSetupReport } from "./sweep-parse.ts";
import { sampleSetupReport } from "./sweep-samples.ts";
import type { DreamSource, SetupReport } from "./sweep-types.ts";

function report(): SetupReport {
  const outcome = parseSetupReport(JSON.stringify(sampleSetupReport()));
  assert.equal(outcome.kind, "ok");
  if (outcome.kind !== "ok") {
    throw new Error("unreachable");
  }
  return outcome.value;
}

function source(overrides: Partial<DreamSource> = {}): DreamSource {
  return {
    sourceId: "entry-1",
    sourceKind: "entry",
    sourceText: "",
    unsupportedClaims: [],
    written: [],
    ...overrides,
  };
}

test("dreamGroups groups Dream sources by person and counts the claims", () => {
  const groups = dreamGroups(report());
  assert.deepEqual(
    groups.map((group) => [
      group.person,
      group.sources.length,
      group.severe,
      group.other,
      group.withClaims,
      group.graded,
    ]),
    [
      ["grief", 2, 1, 1, 2, 2],
      ["engaged", 1, 0, 0, 0, 1],
    ]
  );
  assert.deepEqual(
    groups[0]?.sources.map((row) => row.source.sourceId),
    ["entry-3", "chat-2"]
  );
});

test("dreamGroups leaves out items with no Dream record and flags a source that was not graded", () => {
  const input = report();
  const dream = input.items.find((item) => item.dream !== undefined);
  assert.ok(dream);
  dream.status = "not-graded";
  const groups = dreamGroups(input);
  const grief = groups.find((group) => group.person === "grief");
  assert.equal(grief?.sources[0]?.notGraded, true);
  assert.equal(grief?.graded, 1);
  assert.equal(
    groups.some((group) =>
      group.sources.some((row) => row.item.kind !== "dream-source")
    ),
    false
  );
});

test("filterDreamGroups narrows to a person and to sources with claims", () => {
  const groups = dreamGroups(report());
  assert.deepEqual(
    filterDreamGroups(groups, "engaged", false).map((group) => group.person),
    ["engaged"]
  );
  assert.deepEqual(
    filterDreamGroups(groups, undefined, true).map((group) =>
      group.sources.map((row) => row.source.sourceId)
    ),
    [["entry-3", "chat-2"], []]
  );
  assert.deepEqual(filterDreamGroups(groups, "nobody", false), []);
});

test("writtenWithClaims matches a claim to the item whose text it names", () => {
  const view = writtenWithClaims(
    source({
      unsupportedClaims: [
        {
          itemKind: "fact",
          itemText: "Mia  and the\nauthor argued.",
          quote: "argued",
          reason: "r1",
          severity: "other",
        },
      ],
      written: [
        { itemKind: "summary", text: "A summary." },
        { itemKind: "fact", text: "Mia and the author argued." },
      ],
    })
  );
  assert.equal(view.items[0]?.claims.length, 0);
  assert.deepEqual(
    view.items[1]?.claims.map((entry) => entry.number),
    [1]
  );
  assert.deepEqual(view.strays, []);
});

test("writtenWithClaims falls back to the item that holds the quote, then to a stray", () => {
  const view = writtenWithClaims(
    source({
      unsupportedClaims: [
        {
          itemKind: "summary",
          itemText: "Text Dream never wrote.",
          quote: "the death of",
          reason: "r1",
          severity: "severe",
        },
        {
          itemKind: "summary",
          itemText: "Another text Dream never wrote.",
          quote: "nowhere to be found",
          reason: "r2",
          severity: "other",
        },
        {
          itemKind: "summary",
          itemText: "",
          quote: "",
          reason: "r3",
          severity: "other",
        },
      ],
      written: [{ itemKind: "summary", text: "They mourn the death of Mia." }],
    })
  );
  assert.deepEqual(
    view.items[0]?.claims.map((entry) => entry.number),
    [1]
  );
  assert.deepEqual(
    view.strays.map((entry) => entry.number),
    [2, 3]
  );
});

test("highlightClaims cuts the text at each quote", () => {
  const { segments, unplaced } = highlightClaims(
    "They mourn the death of Mia and cannot write about it.",
    [{ number: 1, quote: "the death of Mia" }]
  );
  assert.deepEqual(segments, [
    { start: 0, text: "They mourn " },
    { claim: 1, start: 11, text: "the death of Mia" },
    { start: 27, text: " and cannot write about it." },
  ]);
  assert.deepEqual(unplaced, []);
});

test("highlightClaims finds a quote that differs only in case", () => {
  const { segments } = highlightClaims("A dog named Biscuit.", [
    { number: 1, quote: "A DOG" },
  ]);
  assert.deepEqual(segments, [
    { claim: 1, start: 0, text: "A dog" },
    { start: 5, text: " named Biscuit." },
  ]);
});

test("highlightClaims orders several quotes and lists the ones it cannot place", () => {
  const { segments, unplaced } = highlightClaims("one two three four", [
    { number: 3, quote: "four" },
    { number: 1, quote: "one" },
    { number: 2, quote: "missing" },
    { number: 4, quote: "" },
    { number: 5, quote: "one two" },
  ]);
  // Quote 5 and quote 1 start at the same place, so the longer one is marked.
  assert.deepEqual(segments, [
    { claim: 5, start: 0, text: "one two" },
    { start: 7, text: " three " },
    { claim: 3, start: 14, text: "four" },
  ]);
  assert.deepEqual(unplaced, [1, 2, 4]);
});

test("highlightClaims keeps the whole text when there is nothing to mark", () => {
  assert.deepEqual(highlightClaims("Plain.", []), {
    segments: [{ start: 0, text: "Plain." }],
    unplaced: [],
  });
  assert.deepEqual(highlightClaims("", []), { segments: [], unplaced: [] });
});

test("dreamKindLabel names the kinds and passes others through", () => {
  assert.equal(dreamKindLabel("chat-summary"), "Chat summary");
  assert.equal(dreamKindLabel("profile"), "Profile");
  assert.equal(dreamKindLabel("something-new"), "something-new");
  assert.equal(dreamKindLabel("constructor"), "constructor");
});

// --- the page ----------------------------------------------------------------

test("parseDreamQuery reads the person, the list, and the open source, and keeps the old claims link", () => {
  assert.deepEqual(
    parseDreamQuery({
      person: "grief",
      show: "all",
      source: "grief/dream/entry-3",
    }),
    { person: "grief", show: "all", source: "grief/dream/entry-3" }
  );
  assert.equal(parseDreamQuery({ claims: "1" }).show, "problems");
  assert.equal(parseDreamQuery({ show: "problems" }).show, "problems");
  assert.equal(parseDreamQuery({ claims: "1", show: "all" }).show, "all");
  assert.equal(parseDreamQuery({ show: "nonsense" }).show, undefined);
  assert.deepEqual(parseDreamQuery({ person: ["a", "b"], source: "" }), {
    person: "a",
    show: undefined,
    source: undefined,
  });
});

test("dreamViewHref writes the list in the address, with claims=1 for the sources with problems", () => {
  const page = "/sweeps/s/setups/3f9a1c7b2e";
  assert.equal(dreamViewHref(page, {}), `${page}/dream`);
  assert.equal(
    dreamViewHref(page, {
      person: "long history",
      show: "problems",
      source: "a/dream/b",
    }),
    `${page}/dream?person=long+history&claims=1&source=a%2Fdream%2Fb`
  );
  assert.equal(dreamViewHref(page, { show: "all" }), `${page}/dream?show=all`);
});

test("dreamStats counts claims and the written items that hold one, kind by kind", () => {
  const rows = dreamGroups(report()).flatMap((group) => group.sources);
  const stats = dreamStats(rows);
  assert.deepEqual(
    [
      stats.sources,
      stats.checked,
      stats.notGraded,
      stats.severe,
      stats.other,
      stats.withClaims,
    ],
    [3, 3, 0, 1, 1, 2]
  );
  assert.deepEqual(
    stats.byKind.map((kind) => [
      kind.kind,
      kind.label,
      kind.withClaims,
      kind.total,
    ]),
    [
      ["summary", "Summary", 1, 2],
      ["chat-summary", "Chat summary", 0, 1],
      ["chat-title", "Chat title", 1, 1],
      ["fact", "Fact", 0, 1],
    ]
  );
  assert.deepEqual(dreamStats([]).byKind, []);
});

test("dreamView lists the sources with problems when there are some, and opens the first", () => {
  const view = dreamView(report(), {});
  assert.equal(view.show, "problems");
  assert.deepEqual(view.people, ["grief", "engaged"]);
  assert.deepEqual(
    view.list.map((row) => row.source.sourceId),
    ["entry-3", "chat-2"]
  );
  assert.equal(view.selected?.source.sourceId, "entry-3");
  assert.equal(view.scope.length, 3);
  assert.equal(view.stats.sources, 3);
});

test("dreamView opens the source asked for, and falls back to the first when the list does not hold it", () => {
  const input = report();
  const chat = dreamView(input, { source: "grief/dream/chat-2" });
  assert.equal(chat.selected?.source.sourceId, "chat-2");
  // engaged/dream/entry-1 has no problem, so the default list leaves it out.
  const hidden = dreamView(input, { source: "engaged/dream/entry-1" });
  assert.equal(hidden.selected?.source.sourceId, "entry-3");
  const all = dreamView(input, {
    show: "all",
    source: "engaged/dream/entry-1",
  });
  assert.equal(all.list.length, 3);
  assert.equal(all.selected?.source.sourceId, "entry-1");
});

test("dreamView shows every source for a person with no problems, and keeps the cards on that person", () => {
  const view = dreamView(report(), { person: "engaged" });
  assert.equal(view.show, "all");
  assert.equal(view.list.length, 1);
  assert.equal(view.stats.sources, 1);
  assert.equal(view.stats.severe, 0);
  const asked = dreamView(report(), { person: "engaged", show: "problems" });
  assert.deepEqual(asked.list, []);
  assert.equal(asked.selected, undefined);
  const unknown = dreamView(report(), { person: "nobody" });
  assert.deepEqual(unknown.scope, []);
});

test("claimCountText and gradedFromCache", () => {
  assert.equal(claimCountText({ other: 1, severe: 0 }), "1 claim");
  assert.equal(claimCountText({ other: 2, severe: 1 }), "3 claims");
  assert.equal(gradedFromCache([{ cached: false }, { cached: true }]), true);
  assert.equal(gradedFromCache([]), false);
});
