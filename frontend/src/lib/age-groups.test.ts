import assert from "node:assert/strict";
import test from "node:test";

import { groupByAge } from "./age-groups.ts";

const now = new Date(2026, 10, 28, 9, 0);
const day = (date: string) => date;

function labels(dates: string[]): [string, string[]][] {
  return groupByAge(dates, day, now).map((group) => [group.label, group.rows]);
}

test("rows group under their sidebar heading, newest first", () => {
  assert.deepEqual(
    labels([
      "2026-11-28",
      "2026-11-28",
      "2026-11-27",
      "2026-11-25",
      "2026-11-19",
      "2026-11-17",
      "2026-11-02",
      "2026-11-01",
      "2026-09-30",
      "2026-09-02",
      "2025-06-01",
    ]),
    [
      ["Today", ["2026-11-28", "2026-11-28"]],
      ["Yesterday", ["2026-11-27"]],
      ["3 days ago", ["2026-11-25"]],
      ["1 week ago", ["2026-11-19", "2026-11-17"]],
      ["3 weeks ago", ["2026-11-02", "2026-11-01"]],
      ["1 month ago", ["2026-09-30"]],
      ["2 months ago", ["2026-09-02"]],
      ["1 year ago", ["2025-06-01"]],
    ]
  );
});

test("a label heads one group even when rows are out of order", () => {
  assert.deepEqual(labels(["2026-11-28", "2026-11-27", "2026-11-28"]), [
    ["Today", ["2026-11-28", "2026-11-28"]],
    ["Yesterday", ["2026-11-27"]],
  ]);
});

test("an empty list has no groups", () => {
  assert.deepEqual(labels([]), []);
});
