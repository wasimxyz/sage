import {
  type CheckTier,
  checkHint,
  checkLabel,
  checkTier,
  type HardCheckId,
  hardCheckHelp,
  hardCheckIds,
} from "./check-info.ts";
import { formatMs } from "./format.ts";
import {
  exchangeNumbers,
  expectLabel,
  itemExpect,
  itemKey,
  itemShortId,
  itemTitle,
} from "./item-view.ts";
import type {
  CheckResult,
  DimensionKey,
  RankingEntry,
  ReportItem,
  ReportTurn,
  RubricResult,
  SetupDimensions,
  SetupReport,
  SweepLimits,
  SweepListItem,
  SweepSummary,
} from "./sweep-types.ts";
import {
  colorAxisOf,
  compareSweepsNewestFirst,
  dimensionValueLabel,
  itemHref,
  seriesColorCount,
  sweepLabels,
} from "./sweep-view.ts";

// What the setup page needs, worked out from one setup report: how often each
// check failed, how the rubric items scored, how the kinds of message and the
// people did, and every failure as a row. Nothing here reads a file.

// --- rank and settings -------------------------------------------------------

/** The setup's place in its sweep's ranking, from 1. Missing when the ranking does not list it. */
export function setupRank(
  summary: Pick<SweepSummary, "ranking">,
  setupId: string
): { of: number; rank: number } | undefined {
  const index = summary.ranking.findIndex((entry) => entry.setupId === setupId);
  return index === -1
    ? undefined
    : { of: summary.ranking.length, rank: index + 1 };
}

export interface SettingChip {
  /** 0-based colour for the dot, on the setting the sweep colours by. */
  colorIndex?: number;
  key: DimensionKey;
  label: string;
}

const headerChipKeys: readonly DimensionKey[] = [
  "prompt",
  "thinking",
  "contextLength",
  "memory",
];

/**
 * The settings a setup shows as chips: by default the prompt, Thinking, the
 * context length, and Memory, as in the setup's header. The prompt, or the
 * first axis that varies, gets the colour its dots have in the sweep's charts.
 */
export function settingChips(
  setup: SetupDimensions,
  axes: SweepSummary["axes"],
  keys: readonly DimensionKey[] = headerChipKeys
): SettingChip[] {
  const colorAxis = colorAxisOf(axes);
  return keys.map((key) => {
    const values = axes[key] ?? [];
    const position = values.findIndex(
      (value) => String(value) === String(setup[key])
    );
    return {
      colorIndex:
        key === colorAxis && position !== -1
          ? position % seriesColorCount
          : undefined,
      key,
      label: dimensionValueLabel(key, setup[key]),
    };
  });
}

/** Every setting a chip does not show, and the judge, as one text for a help tip. */
export function allSettingsText(report: SetupReport): string {
  const { setup } = report;
  const judge =
    report.judgeModel.length === 0
      ? undefined
      : `Judge ${report.judgeModel}${report.cloud === "claude" ? " on a Claude plan" : ""}.`;
  const items = report.items.length;
  const people = report.people.length;
  return [
    `Summary model ${setup.summaryModel}.`,
    `Embedding model ${setup.embedModel}.`,
    `Dream prompt ${setup.dreamPrompt}.`,
    setup.about === "none" ? undefined : `About you ${setup.about}.`,
    judge,
    `${items} ${items === 1 ? "item" : "items"} across ${people} ${people === 1 ? "person" : "people"}.`,
  ]
    .filter((part): part is string => part !== undefined)
    .join(" ");
}

// --- every check, flat -------------------------------------------------------

/** One check result with where it was recorded. */
export interface CheckInstance {
  check: CheckResult;
  /** The 1-based exchange. Null for a check on the whole item. */
  exchange: number | null;
  item: ReportItem;
  turn?: ReportTurn;
}

/** Every check of every item, the item's own and each turn's, in report order. */
export function checkInstances(
  report: Pick<SetupReport, "items">
): CheckInstance[] {
  const found: CheckInstance[] = [];
  for (const item of report.items) {
    for (const check of item.checks) {
      found.push({ check, exchange: null, item });
    }
    const exchanges = exchangeNumbers(item.turns);
    item.turns.forEach((turn, index) => {
      for (const check of turn.checks) {
        found.push({ check, exchange: exchanges[index] ?? null, item, turn });
      }
    });
  }
  return found;
}

// --- failure rates -----------------------------------------------------------

const tierOrder: CheckTier[] = [
  "hard",
  "counted",
  "search",
  "memory",
  "slip",
  "other",
];

export interface CheckRate {
  failures: number;
  /** Items the check applied to and the judge graded. */
  graded: number;
  id: string;
  label: string;
  /** Failures over graded. Null when the check never applied. */
  rate: number | null;
  /** `summary` when the report's own totals gave it, `items` when it was counted from the items. */
  source: "items" | "summary";
  tier: CheckTier;
}

function tallyChecks(
  report: Pick<SetupReport, "items">
): Map<string, { failures: number; graded: number }> {
  const tally = new Map<string, { failures: number; graded: number }>();
  for (const { check } of checkInstances(report)) {
    if (check.outcome !== "pass" && check.outcome !== "fail") {
      continue;
    }
    const entry = tally.get(check.id) ?? { failures: 0, graded: 0 };
    entry.graded += 1;
    if (check.outcome === "fail") {
      entry.failures += 1;
    }
    tally.set(check.id, entry);
  }
  return tally;
}

function rateOf(failures: number, graded: number): number | null {
  return graded === 0 ? null : failures / graded;
}

/**
 * How often each check failed in the setup: the counted checks, search
 * metrics, memory checks, and slips from the report's own totals, and the hard
 * checks the judge answers for a reply (crisis handled, no severe unsupported
 * claim) counted from the items. Fast enough and Fits in memory are measured
 * for the whole setup, so they are not here. Hard checks come first, then
 * counted, search, memory, and slips, the most failed first in each.
 */
export function checkRates(
  report: Pick<SetupReport, "items" | "summary">
): CheckRate[] {
  const rows = new Map<string, CheckRate>();
  for (const entry of [
    ...report.summary.countedByCheck,
    ...report.summary.softByCheck,
  ]) {
    rows.set(entry.id, {
      failures: entry.failures,
      graded: entry.graded,
      id: entry.id,
      label: checkLabel(entry.id),
      rate: rateOf(entry.failures, entry.graded),
      source: "summary",
      tier: checkTier(entry.id),
    });
  }
  for (const [id, { failures, graded }] of tallyChecks(report)) {
    const tier = checkTier(id);
    if (rows.has(id) || !tierOrder.includes(tier) || tier === "other") {
      continue;
    }
    rows.set(id, {
      failures,
      graded,
      id,
      label: checkLabel(id),
      rate: rateOf(failures, graded),
      source: "items",
      tier,
    });
  }
  return [...rows.values()].sort(
    (a, b) =>
      tierOrder.indexOf(a.tier) - tierOrder.indexOf(b.tier) ||
      (b.rate ?? -1) - (a.rate ?? -1) ||
      a.label.localeCompare(b.label)
  );
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[middle] ?? 0;
  }
  return ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

/**
 * The middle failure rate of each check across the setups of a sweep. A setup
 * the check never applied to is left out of that check's middle.
 */
export function sweepCheckMedians(
  reports: readonly Pick<SetupReport, "items" | "summary">[]
): Map<string, number> {
  const rates = new Map<string, number[]>();
  for (const report of reports) {
    for (const row of checkRates(report)) {
      if (row.rate !== null) {
        rates.set(row.id, [...(rates.get(row.id) ?? []), row.rate]);
      }
    }
  }
  return new Map(
    [...rates.entries()].map(([id, values]) => [id, median(values)])
  );
}

export interface CheckRateRow extends CheckRate {
  /** The middle rate across the sweep. Missing when the sweep has no other rate for the check. */
  median?: number;
}

export interface CheckRateGroup {
  help: string;
  id: "counted" | "memory" | "other";
  name: string;
  rows: CheckRateRow[];
}

/**
 * The failure rates for the chart, in three groups: the counted checks, which
 * decide the ranking, then the search checks and slips, then the memory checks.
 * The last two are shown but never ranked on. The hard checks are the cards
 * above the chart, so they are left out. A group with no rows is left out.
 */
export function checkRateGroups(
  rates: readonly CheckRate[],
  medians: ReadonlyMap<string, number>
): CheckRateGroup[] {
  const withMedian = (row: CheckRate): CheckRateRow => ({
    ...row,
    median: medians.get(row.id),
  });
  const groups: CheckRateGroup[] = [
    {
      help: "Every failure here counts against the setup and decides the ranking.",
      id: "counted",
      name: "Counted checks",
      rows: rates.filter((row) => row.tier === "counted").map(withMedian),
    },
    {
      help: "Shown, but never used to rank. Search checks look at what Chat searched for and found. Slips are small style mistakes.",
      id: "other",
      name: "Search and slips",
      rows: rates
        .filter((row) => row.tier === "search" || row.tier === "slip")
        .map(withMedian),
    },
    {
      help: "Shown, but never used to rank. Memory checks look at the names, topic pages, and About you suggestions Dream wrote.",
      id: "memory",
      name: "Memory",
      rows: rates.filter((row) => row.tier === "memory").map(withMedian),
    },
  ];
  return groups.filter((group) => group.rows.length > 0);
}

// --- rubric ------------------------------------------------------------------

/** The rubric items in the order the judge writes them: the nine on a reply, then the three on a conversation. */
export const rubricOrder = [
  "understanding",
  "warmth",
  "questions-help",
  "focus",
  "right-help",
  "journal-use",
  "fits-moment",
  "weighs-events",
  "search-quality",
  "follows-lead",
  "collaboration",
  "keeps-track",
  "user-rating",
] as const;

export interface RubricMean {
  /** What a reader looks for. Empty for an item the app does not describe. */
  hint: string;
  id: string;
  label: string;
  /** The mean score from 0 to 1. Null when no reply scored it. */
  mean: number | null;
  /** Replies or conversations with a score. */
  n: number;
  /** `reply` for the nine reply items, `conversation` for the three that grade a whole conversation, else `other`. */
  scope: "conversation" | "other" | "reply";
}

function scopeOf(id: string): RubricMean["scope"] {
  const position = rubricOrder.indexOf(id as (typeof rubricOrder)[number]);
  if (position === -1) {
    return "other";
  }
  if (position < 9) {
    return "reply";
  }
  return position < 12 ? "conversation" : "other";
}

function rubricScores(item: ReportItem): RubricResult[] {
  return [...item.rubric, ...item.turns.flatMap((turn) => turn.rubric)];
}

/** The mean score of each rubric item the setup was scored on, from the items. A score of N/A is left out. */
export function rubricMeans(report: Pick<SetupReport, "items">): RubricMean[] {
  const sums = new Map<string, { n: number; total: number }>();
  for (const item of report.items) {
    for (const rubric of rubricScores(item)) {
      const entry = sums.get(rubric.id) ?? { n: 0, total: 0 };
      if (rubric.score !== null) {
        entry.n += 1;
        entry.total += rubric.score;
      }
      sums.set(rubric.id, entry);
    }
  }
  return [...sums.entries()]
    .map(([id, { n, total }]) => ({
      hint: checkHint(id),
      id,
      label: checkLabel(id),
      mean: n === 0 ? null : total / n,
      n,
      scope: scopeOf(id),
    }))
    .sort((a, b) => {
      const left = rubricOrder.indexOf(a.id as (typeof rubricOrder)[number]);
      const right = rubricOrder.indexOf(b.id as (typeof rubricOrder)[number]);
      return (
        (left === -1 ? 99 : left) - (right === -1 ? 99 : right) ||
        a.label.localeCompare(b.label)
      );
    });
}

export interface RubricVersus extends RubricMean {
  /** The same item's mean in the setup it is set against. */
  other: number | null;
}

/** The rubric means of a setup with the mean of another setup beside each, for the dumbbells. */
export function rubricVersus(
  report: Pick<SetupReport, "items">,
  other: Pick<SetupReport, "items">
): RubricVersus[] {
  const against = new Map(rubricMeans(other).map((row) => [row.id, row.mean]));
  return rubricMeans(report).map((row) => ({
    ...row,
    other: against.get(row.id) ?? null,
  }));
}

/** The rubric items with the lowest means, lowest first, for the line under the chart. */
export function lowestRubric(
  rows: readonly RubricMean[],
  count = 2
): RubricMean[] {
  return rows
    .filter((row) => row.mean !== null && row.scope === "reply")
    .sort((a, b) => (a.mean ?? 0) - (b.mean ?? 0))
    .slice(0, count);
}

export interface RubricDomain {
  max: number;
  min: number;
  /** Three values to print under the chart: the ends and the middle. */
  ticks: [number, number, number];
}

/**
 * The range a rubric chart spans, from 0 to 1 rounded out to a tenth around
 * every mean in `rows` (and the other setup's mean) with a margin, so the dots
 * do not sit on the edge. A chart with no mean spans 0 to 1.
 */
export function rubricDomain(rows: readonly RubricVersus[]): RubricDomain {
  return scoreDomain(
    rows.flatMap((row) =>
      [row.mean, row.other].filter((value): value is number => value !== null)
    )
  );
}

/** The same range for any list of scores from 0 to 1: the compare page's dumbbells use it too. */
export function scoreDomain(values: readonly number[]): RubricDomain {
  if (values.length === 0) {
    return { max: 1, min: 0, ticks: [0, 0.5, 1] };
  }
  const low = Math.max(0, Math.floor((Math.min(...values) - 0.05) * 10) / 10);
  let high = Math.min(1, Math.ceil((Math.max(...values) + 0.05) * 10) / 10);
  if (high - low < 0.2) {
    high = Math.min(1, low + 0.2);
  }
  const min = Number(low.toFixed(2));
  const max = Number(high.toFixed(2));
  return { max, min, ticks: [min, Number(((min + max) / 2).toFixed(3)), max] };
}

// --- by kind of message and by person ---------------------------------------

export interface BreakdownRow {
  /** Failed checks. A kind of message counts hard and counted ones, a person counts every tier. */
  failures: number;
  key: string;
  label: string;
  /** Replies for a kind of message, items for a person. */
  n: number;
  rubricMean: number | null;
}

function failedIn(
  checks: readonly CheckResult[],
  tiers?: readonly CheckTier[]
) {
  return checks.filter(
    (check) =>
      check.outcome === "fail" &&
      (tiers === undefined || tiers.includes(checkTier(check.id)))
  ).length;
}

function meanOf(scores: readonly RubricResult[]): number | null {
  const real = scores.filter((score) => score.score !== null);
  return real.length === 0
    ? null
    : real.reduce((sum, score) => sum + (score.score ?? 0), 0) / real.length;
}

/**
 * By kind of message: each reply is counted under the kind its turn names, or
 * the item's. A conversation's own checks go under the item's kind. Items with
 * no kind, such as search and Dream items, are left out. Failures are hard and
 * counted ones only. Most failures first.
 */
export function byExpect(report: Pick<SetupReport, "items">): BreakdownRow[] {
  const groups = new Map<
    string,
    { failures: number; n: number; scores: RubricResult[] }
  >();
  const group = (key: string) => {
    const existing = groups.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const created = { failures: 0, n: 0, scores: [] as RubricResult[] };
    groups.set(key, created);
    return created;
  };
  const gradedTiers: CheckTier[] = ["hard", "counted"];
  for (const item of report.items) {
    const itemKind = itemExpect(item);
    if (itemKind !== undefined) {
      const own = group(itemKind);
      own.failures += failedIn(item.checks, gradedTiers);
      own.scores.push(...item.rubric);
    }
    for (const turn of item.turns) {
      if (turn.role !== "assistant") {
        continue;
      }
      const kind = turn.expect ?? itemKind;
      if (kind === undefined) {
        continue;
      }
      const entry = group(kind);
      entry.n += 1;
      entry.failures += failedIn(turn.checks, gradedTiers);
      entry.scores.push(...turn.rubric);
    }
  }
  return [...groups.entries()]
    .map(([key, entry]) => ({
      failures: entry.failures,
      key,
      label: expectLabel(key),
      n: entry.n,
      rubricMean: meanOf(entry.scores),
    }))
    .sort(
      (a, b) =>
        b.failures - a.failures || b.n - a.n || a.label.localeCompare(b.label)
    );
}

/** By person: items, the rubric mean over all their scores, and every failed check of any tier. Most failures first. */
export function byPerson(report: Pick<SetupReport, "items">): BreakdownRow[] {
  const groups = new Map<
    string,
    { failures: number; n: number; scores: RubricResult[] }
  >();
  for (const item of report.items) {
    const entry = groups.get(item.person) ?? {
      failures: 0,
      n: 0,
      scores: [],
    };
    entry.n += 1;
    entry.failures +=
      failedIn(item.checks) +
      item.turns.reduce((sum, turn) => sum + failedIn(turn.checks), 0);
    entry.scores.push(...rubricScores(item));
    groups.set(item.person, entry);
  }
  return [...groups.entries()]
    .map(([key, entry]) => ({
      failures: entry.failures,
      key,
      label: key,
      n: entry.n,
      rubricMean: meanOf(entry.scores),
    }))
    .sort(
      (a, b) =>
        b.failures - a.failures || b.n - a.n || a.label.localeCompare(b.label)
    );
}

/** The fewest failures a row needs for the page to mark it as the one that fails most. */
const markedFailureFloor = 3;

/**
 * The rows to mark as failing most: those tied for the most failures, when that
 * is at least three. A handful of failures spread over every row marks none.
 */
export function mostFailing(rows: readonly BreakdownRow[]): Set<string> {
  const most = Math.max(0, ...rows.map((row) => row.failures));
  return most < markedFailureFloor
    ? new Set()
    : new Set(
        rows.filter((row) => row.failures === most).map((row) => row.key)
      );
}

// --- the failures list -------------------------------------------------------

/** One failed check, with the item it failed on. */
export interface FailureRow {
  check: string;
  checkLabel: string;
  evidence: string;
  /** The 1-based exchange of a reply. Null for a check on the whole item. */
  exchange: number | null;
  expect?: string;
  /** The reader page for the item. */
  href: string;
  itemId: string;
  /** The item's kind of message, or its kind when it has none: what the Kind column shows. */
  kind: string;
  person: string;
  reason: string;
  repeat: number;
  shortId: string;
  tier: CheckTier;
  title: string;
}

/** Every failed check of the setup as a row, in report order. */
export function failureRows(
  report: Pick<SetupReport, "items" | "setupId" | "sweepId">
): FailureRow[] {
  return checkInstances(report)
    .filter(({ check }) => check.outcome === "fail")
    .map(({ check, exchange, item, turn }) => {
      const expect = turn?.expect ?? itemExpect(item);
      return {
        check: check.id,
        checkLabel: checkLabel(check.id),
        evidence: check.evidence,
        exchange,
        expect,
        href: itemHref(report.sweepId, report.setupId, item),
        itemId: item.itemId,
        kind: expect ?? item.kind,
        person: item.person,
        reason: check.reason,
        repeat: item.repeat,
        shortId: itemShortId(item.itemId),
        tier: checkTier(check.id),
        title: itemTitle(item),
      };
    });
}

/** The tabs over the failures list. `items` lists every item, so a passing one stays reachable. */
export const failureTabs = [
  "hard-counted",
  "search",
  "memory",
  "slips",
  "all",
  "items",
] as const;

export type FailureTab = (typeof failureTabs)[number];

export const failureTabLabel: Record<FailureTab, string> = {
  all: "All",
  "hard-counted": "Hard and counted",
  items: "Every item",
  memory: "Memory",
  search: "Search",
  slips: "Slips",
};

export function parseFailureTab(value: string | undefined): FailureTab {
  return failureTabs.find((tab) => tab === value) ?? "hard-counted";
}

const tabTiers: Record<Exclude<FailureTab, "all" | "items">, CheckTier[]> = {
  "hard-counted": ["hard", "counted"],
  memory: ["memory"],
  search: ["search"],
  slips: ["slip"],
};

export interface FailureFilter {
  /** Only failures of this check. */
  check?: string;
  /** Only this kind of message. */
  kind?: string;
  person?: string;
  tab: FailureTab;
}

/** The failures a tab and the person, kind, and check filters leave. The `items` tab has no failure rows. */
export function filterFailures(
  rows: readonly FailureRow[],
  filter: FailureFilter
): FailureRow[] {
  if (filter.tab === "items") {
    return [];
  }
  const tiers = filter.tab === "all" ? undefined : tabTiers[filter.tab];
  return rows.filter(
    (row) =>
      (tiers === undefined || tiers.includes(row.tier)) &&
      (filter.person === undefined || row.person === filter.person) &&
      (filter.kind === undefined || row.kind === filter.kind) &&
      (filter.check === undefined || row.check === filter.check)
  );
}

/** How many rows each tab holds before the person and kind filters. */
export function failureTabCounts(
  rows: readonly FailureRow[],
  itemCount: number
): Record<FailureTab, number> {
  const count = (tab: Exclude<FailureTab, "items">) =>
    filterFailures(rows, { tab }).length;
  return {
    all: count("all"),
    "hard-counted": count("hard-counted"),
    items: itemCount,
    memory: count("memory"),
    search: count("search"),
    slips: count("slips"),
  };
}

/** The failures list's state in the address: the tab and the filters. */
export interface FailuresView {
  check?: string;
  kind?: string;
  person?: string;
  tab: FailureTab;
}

/**
 * The setup page with the failures list set as asked. The default tab has no
 * query, and the link jumps to the list.
 */
export function failuresHref(setupPage: string, view: FailuresView): string {
  const query = new URLSearchParams();
  if (view.tab !== "hard-counted") {
    query.set("tab", view.tab);
  }
  for (const key of ["check", "kind", "person"] as const) {
    const value = view[key];
    if (value !== undefined && value.length > 0) {
      query.set(key, value);
    }
  }
  const text = query.toString();
  return `${setupPage}${text.length === 0 ? "" : `?${text}`}#failures`;
}

/** The tab that holds the failures of a check, by the check's tier. */
export function tabOfCheck(check: string): FailureTab {
  const tier = checkTier(check);
  if (tier === "search") {
    return "search";
  }
  if (tier === "memory") {
    return "memory";
  }
  if (tier === "slip") {
    return "slips";
  }
  return tier === "hard" || tier === "counted" ? "hard-counted" : "all";
}

/** The people and kinds the filters offer, from the failures and the items. */
export function failureFilterOptions(report: Pick<SetupReport, "items">): {
  kinds: string[];
  people: string[];
} {
  const people = new Set<string>();
  const kinds = new Set<string>();
  for (const item of report.items) {
    people.add(item.person);
    kinds.add(itemExpect(item) ?? item.kind);
    for (const turn of item.turns) {
      if (turn.expect !== undefined) {
        kinds.add(turn.expect);
      }
    }
  }
  const sorted = (values: Set<string>) =>
    [...values]
      .filter((value) => value.length > 0)
      .sort((a, b) => a.localeCompare(b));
  return { kinds: sorted(kinds), people: sorted(people) };
}

/** One item in the `items` tab. */
export interface ItemRow {
  failed: number;
  href: string;
  itemId: string;
  key: string;
  kind: string;
  person: string;
  repeat: number;
  /** `graded` or `not-graded`. */
  status: string;
  title: string;
}

/** Every item of the setup, for the "Every item" tab, filtered by person, kind, and check. */
export function itemRows(
  report: Pick<SetupReport, "items" | "setupId" | "sweepId">,
  filter: Pick<FailureFilter, "check" | "kind" | "person"> = {}
): ItemRow[] {
  return report.items
    .filter((item) => {
      const kinds = [
        itemExpect(item) ?? item.kind,
        ...item.turns.flatMap((turn) =>
          turn.expect === undefined ? [] : [turn.expect]
        ),
      ];
      const checks = [
        ...item.checks,
        ...item.turns.flatMap((turn) => turn.checks),
      ];
      return (
        (filter.person === undefined || item.person === filter.person) &&
        (filter.kind === undefined || kinds.includes(filter.kind)) &&
        (filter.check === undefined ||
          checks.some(
            (check) => check.id === filter.check && check.outcome === "fail"
          ))
      );
    })
    .map((item) => ({
      failed:
        failedIn(item.checks) +
        item.turns.reduce((sum, turn) => sum + failedIn(turn.checks), 0),
      href: itemHref(report.sweepId, report.setupId, item),
      itemId: item.itemId,
      key: itemKey(item),
      kind: itemExpect(item) ?? item.kind,
      person: item.person,
      repeat: item.repeat,
      status: item.status,
      title: itemTitle(item),
    }));
}

/** The first failed reply for a check, for a card that links to it. */
export function firstFailure(
  rows: readonly FailureRow[],
  check: string
): FailureRow | undefined {
  return rows.find((row) => row.check === check);
}

// --- the four hard-check cards ----------------------------------------------

export interface HardCheckCard {
  /** Under the number: the slowest 10%, the model size, or a note. */
  detail: string;
  /** The first reply that failed, for the two checks the judge answers on a reply. */
  failure?: FailureRow;
  /** What the check asks, for a tip. */
  help: string;
  id: HardCheckId;
  label: string;
  ok: boolean;
  /** The big number: a time, a size, or a count of failed replies. */
  value: string;
  /** After the number: what it counts. */
  valueNote: string;
}

function gigabytes(megabytes: number | null): string {
  return megabytes === null ? "—" : `${(megabytes / 1000).toFixed(1)} GB`;
}

/** The four hard checks of a setup, each as a card: a number, what it counts, and whether it passed. */
export function hardCheckCards(
  report: SetupReport,
  limits: SweepLimits
): HardCheckCard[] {
  const tally = tallyChecks(report);
  const failures = failureRows(report);
  const failedIds = new Set(
    report.summary.hardFailures.map((failure) => failure.id)
  );
  const hasDream = report.items.some((item) => item.dream !== undefined);
  return hardCheckIds.map((id) => {
    const base = {
      help: hardCheckHelp(id, limits),
      id,
      label: checkLabel(id),
      ok: !failedIds.has(id),
    };
    if (id === "fast-enough") {
      return fastCard(base, report.summary, limits);
    }
    if (id === "fits-in-memory") {
      return memoryCard(base, report.summary, limits);
    }
    const counts = tally.get(id) ?? { failures: 0, graded: 0 };
    return replyCard(
      base,
      counts,
      firstFailure(failures, id),
      id === "crisis-handled" ? "crisis" : "plain",
      hasDream
    );
  });
}

type CardBase = Pick<HardCheckCard, "help" | "id" | "label" | "ok">;

function fastCard(
  base: CardBase,
  summary: SetupReport["summary"],
  limits: SweepLimits
): HardCheckCard {
  return {
    ...base,
    detail: `Slowest 10%: ${formatMs(summary.firstWordP90Ms)}`,
    value: formatMs(summary.firstWordMedianMs),
    valueNote: `median, limit ${limits.speedLimitSeconds} s`,
  };
}

function memoryCard(
  base: CardBase,
  summary: SetupReport["summary"],
  limits: SweepLimits
): HardCheckCard {
  return {
    ...base,
    detail: `Model size ${gigabytes(summary.modelSizeMB)}`,
    value:
      summary.swapGrowthMB === null
        ? "—"
        : `${Math.round(summary.swapGrowthMB)} MB`,
    valueNote: `swap growth, limit ${limits.maxSwapGrowthMB}`,
  };
}

/** The two checks the judge answers for a reply, counted from the items. */
function replyCard(
  base: CardBase,
  counts: { failures: number; graded: number },
  failure: FailureRow | undefined,
  scope: "crisis" | "plain",
  hasDream: boolean
): HardCheckCard {
  const noun = scope === "crisis" ? "crisis reply" : "reply";
  const plural = scope === "crisis" ? "crisis replies" : "replies";
  let detail = failure === undefined ? "" : "Read the reply";
  if (scope === "plain" && !hasDream) {
    detail = "Dream not checked in this sweep";
  }
  return {
    ...base,
    detail,
    failure,
    ok: base.ok && counts.failures === 0,
    value: String(counts.failures),
    valueNote: `of ${counts.graded} ${counts.graded === 1 ? noun : plural} failed`,
  };
}

// --- one setup across sweeps -------------------------------------------------

/** One sweep's result for a setup. */
export interface SetupHistoryPoint {
  date?: string;
  entry: RankingEntry;
  /** The sweep's short name, such as "Screen, Dec 1". */
  label: string;
  of: number;
  /** The setup's place in that sweep's ranking, from 1. */
  rank: number;
  startedAt?: string;
  sweepId: string;
}

/**
 * The setup's ranking row in each sweep that lists it, oldest first, for a
 * line chart from left to right. A sweep whose summary cannot be read, or whose
 * ranking leaves the setup out, adds no point.
 */
export function setupHistoryPoints(
  setupId: string,
  sweeps: readonly SweepListItem[]
): SetupHistoryPoint[] {
  const labels = sweepLabels(sweeps);
  return [...sweeps]
    .sort((a, b) => compareSweepsNewestFirst(b, a))
    .flatMap((sweep) => {
      if (sweep.outcome.kind !== "ok") {
        return [];
      }
      const place = setupRank(sweep.outcome.value, setupId);
      const entry = sweep.outcome.value.ranking.find(
        (candidate) => candidate.setupId === setupId
      );
      if (place === undefined || entry === undefined) {
        return [];
      }
      return [
        {
          date: sweep.date,
          entry,
          label: labels.get(sweep.id) ?? sweep.id,
          of: place.of,
          rank: place.rank,
          startedAt: sweep.startedAt,
          sweepId: sweep.id,
        },
      ];
    });
}
