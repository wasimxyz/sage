import { type CheckTier, checkLabel, checkTier } from "./check-info.ts";
import {
  formatMegabytes,
  formatMs,
  formatPerItem,
  formatRate,
  formatScore,
  printedGap,
} from "./format.ts";
import {
  exchangeCount,
  itemCheckRows,
  itemExpect,
  itemKey,
  scopeLabel,
} from "./item-view.ts";
import { mustPassState, unmeasuredChecks } from "./must-pass.ts";
import { gradeView } from "./reader-view.ts";
import {
  checkInstances,
  checkRates,
  rubricMeans,
  scoreDomain,
} from "./setup-view.ts";
import type {
  DimensionKey,
  ParseOutcome,
  ReportItem,
  SetupDimensions,
  SetupReport,
  SweepLimits,
  SweepListItem,
  SweepSummary,
} from "./sweep-types.ts";
import { dimensionKeys } from "./sweep-types.ts";
import {
  compareHref,
  dimensionLabel,
  dimensionValueLabel,
  failedCheckCount,
  settingPhrase,
  setupName,
  sweepLabels,
} from "./sweep-view.ts";

type Params = Record<string, string | string[] | undefined>;

/** What the compare page reads from its address. */
export interface CompareQuery {
  a?: string;
  b?: string;
  /** The sweep B comes from, when it is not the sweep in the route. A comes from the route's sweep. */
  bsweep?: string;
  expect?: string;
  /** Only items where either setup failed a check. */
  failing: boolean;
  kind?: string;
  /** Only the items that changed this way between A and B. */
  outcome?: ItemOutcome;
  person?: string;
}

function first(value: string | string[] | undefined): string | undefined {
  const text = Array.isArray(value) ? value[0] : value;
  return text === undefined || text.length === 0 ? undefined : text;
}

export function parseCompareQuery(params: Params): CompareQuery {
  const failing = first(params.failing);
  return {
    a: first(params.a),
    b: first(params.b),
    bsweep: first(params.bsweep),
    expect: first(params.expect),
    failing: failing === "1" || failing === "true" || failing === "on",
    kind: first(params.kind),
    outcome: parseItemOutcome(first(params.outcome)),
    person: first(params.person),
  };
}

/** The part of the query the filters own, as the pairs a link or a form needs. */
export function filterParams(query: CompareQuery): Record<string, string> {
  const params: Record<string, string> = {};
  if (query.person !== undefined) {
    params.person = query.person;
  }
  if (query.kind !== undefined) {
    params.kind = query.kind;
  }
  if (query.expect !== undefined) {
    params.expect = query.expect;
  }
  if (query.failing) {
    params.failing = "1";
  }
  if (query.outcome !== undefined) {
    params.outcome = query.outcome;
  }
  return params;
}

/** One item as both setups ran it. A side is missing when that setup has no such item. */
export interface ComparedItem {
  a?: ReportItem;
  b?: ReportItem;
  expect?: string;
  itemId: string;
  key: string;
  kind: string;
  person: string;
  repeat: number;
}

/** Pairs the items of two setups by item id and repeat, ordered by person, then id, then repeat. */
export function pairItems(a: SetupReport, b: SetupReport): ComparedItem[] {
  const byKey = new Map<string, ComparedItem>();
  for (const [side, report] of [
    ["a", a],
    ["b", b],
  ] as const) {
    for (const item of report.items) {
      const key = itemKey(item);
      const existing = byKey.get(key);
      if (existing === undefined) {
        byKey.set(key, {
          [side]: item,
          expect: itemExpect(item),
          itemId: item.itemId,
          key,
          kind: item.kind,
          person: item.person,
          repeat: item.repeat,
        });
      } else {
        existing[side] = item;
        existing.expect ??= itemExpect(item);
      }
    }
  }
  return [...byKey.values()].sort(
    (x, y) =>
      x.person.localeCompare(y.person) ||
      x.itemId.localeCompare(y.itemId) ||
      x.repeat - y.repeat
  );
}

/** True when either setup failed a check on the item. */
export function failsOnEitherSide(item: ComparedItem): boolean {
  return (
    (item.a !== undefined && failedCheckCount(item.a) > 0) ||
    (item.b !== undefined && failedCheckCount(item.b) > 0)
  );
}

export function filterCompared(
  items: readonly ComparedItem[],
  query: CompareQuery
): ComparedItem[] {
  return items.filter(
    (item) =>
      (query.person === undefined || item.person === query.person) &&
      (query.kind === undefined || item.kind === query.kind) &&
      (query.expect === undefined || item.expect === query.expect) &&
      (!query.failing || failsOnEitherSide(item)) &&
      (query.outcome === undefined || itemOutcome(item) === query.outcome)
  );
}

/** The items with the most to read first: ones that fail a must-pass check in B, then in A, and then the most failed checks in B. */
export function worstFirst(items: readonly ComparedItem[]): ComparedItem[] {
  const hard = (item: ReportItem | undefined) =>
    item === undefined
      ? 0
      : checkInstances({ items: [item] }).filter(
          ({ check }) =>
            check.outcome === "fail" && checkTier(check.id) === "hard"
        ).length;
  const failed = (item: ReportItem | undefined) =>
    item === undefined ? 0 : sideChecks(item).core.length;
  const weights = new Map(
    items.map((item) => [
      item.key,
      [hard(item.b), hard(item.a), failed(item.b)] as const,
    ])
  );
  return [...items].sort((x, y) => {
    const left = weights.get(x.key) ?? [0, 0, 0];
    const right = weights.get(y.key) ?? [0, 0, 0];
    return right[0] - left[0] || right[1] - left[1] || right[2] - left[2];
  });
}

export interface FilterOptions {
  expects: string[];
  kinds: string[];
  people: string[];
}

function sortedUnique(values: Iterable<string | undefined>): string[] {
  return [
    ...new Set(
      [...values].filter(
        (value): value is string => value !== undefined && value.length > 0
      )
    ),
  ].sort((x, y) => x.localeCompare(y));
}

/** The values each filter can take, from the items of both setups. */
export function filterOptions(items: readonly ComparedItem[]): FilterOptions {
  return {
    expects: sortedUnique(items.map((item) => item.expect)),
    kinds: sortedUnique(items.map((item) => item.kind)),
    people: sortedUnique(items.map((item) => item.person)),
  };
}

/** The dimensions on which two setups differ. */
export function differingDimensions(
  a: SetupDimensions,
  b: SetupDimensions
): DimensionKey[] {
  return dimensionKeys.filter((key) => a[key] !== b[key]);
}

/**
 * What an opened item calls one side: the model that wrote it when the two
 * sides used different ones, else the settings that differ, such as "Memory on".
 * Chat's model writes a reply, and the summary model writes a Dream item.
 * Missing when the two setups are the same.
 */
export function sideName(
  setup: SetupDimensions,
  other: SetupDimensions,
  dream: boolean
): string | undefined {
  const model = dream ? "summaryModel" : "chatModel";
  if (setup[model] !== other[model]) {
    return setup[model];
  }
  const differing = differingDimensions(setup, other);
  return differing.length === 0
    ? undefined
    : differing.map((key) => dimensionValueLabel(key, setup[key])).join(", ");
}

// --- one item, opened --------------------------------------------------------

/** Why a side failed, or what else the judge noticed: the words it quotes and its reason. */
export interface Finding {
  key: string;
  /** The check, and the exchange when the item has several. Missing for a Dream claim, which the text above already marks. */
  label?: string;
  /** The words quoted, then any other lines, such as what the journal says. */
  quotes: string[];
  reason: string;
}

/** The two checks that come from Dream's claims. The claims say the same thing in more detail. */
const claimChecks = ["dream-supported", "no-severe-unsupported"];

/**
 * What to read under one side of an opened item. A Dream item lists its
 * unsupported claims in place of the checks they fail. Any other failed or
 * ungraded check is listed by name.
 */
export function itemFindings(item: ReportItem): Finding[] {
  const claims = item.dream?.unsupportedClaims ?? [];
  const several = exchangeCount(item.turns) > 1;
  const { failed, notGraded } = gradeView(itemCheckRows(item));
  return [
    ...claims.map((claim, index) => ({
      key: `claim-${index}`,
      quotes: claim.quote.length > 0 ? [`“${claim.quote}”`] : [],
      reason: claim.reason,
    })),
    ...[...failed, ...notGraded]
      .filter((card) => claims.length === 0 || !claimChecks.includes(card.id))
      .map((card, index) => ({
        key: `${card.id}-${index}`,
        label: [
          card.label,
          ...(several ? [scopeLabel(card)] : []),
          ...(card.outcome === "not-graded" ? ["not graded"] : []),
        ].join(" · "),
        quotes: [
          ...(card.evidence.length > 0 ? [`“${card.evidence}”`] : []),
          ...card.notes,
        ],
        reason: card.reason,
      })),
  ];
}

/** How many items each side lacks, for a note above the list. */
export function missingCounts(items: readonly ComparedItem[]): {
  a: number;
  b: number;
} {
  return {
    a: items.filter((item) => item.a === undefined).length,
    b: items.filter((item) => item.b === undefined).length,
  };
}

// --- what changed between A and B --------------------------------------------

/**
 * What happened to an item between A and B, on its hard and counted checks:
 * fixed (A failed, B passes), broke (A passed, B fails), or the same on both
 * sides, failing or passing.
 */
export type ItemOutcome = "both-fail" | "both-pass" | "broke" | "fixed";

export const itemOutcomes: readonly ItemOutcome[] = [
  "broke",
  "fixed",
  "both-fail",
  "both-pass",
];

export const itemOutcomeLabel: Record<ItemOutcome, string> = {
  "both-fail": "Both fail",
  "both-pass": "Both pass",
  broke: "Broke",
  fixed: "Fixed",
};

export function parseItemOutcome(
  value: string | undefined
): ItemOutcome | undefined {
  return itemOutcomes.find((outcome) => outcome === value);
}

const graded: CheckTier[] = ["hard", "counted"];

/** Failed hard and counted checks of an item, its own and each turn's. */
export function coreFailureCount(item: ReportItem): number {
  return checkInstances({ items: [item] }).filter(
    ({ check }) =>
      check.outcome === "fail" && graded.includes(checkTier(check.id))
  ).length;
}

/**
 * Fixed, broke, both fail, or both pass. Missing when a setup lacks the item,
 * or when a side has no grade: the judge could not grade it, or it was skipped
 * because it did not apply, such as a retrieval item with memory off.
 */
export function itemOutcome(pair: ComparedItem): ItemOutcome | undefined {
  const { a, b } = pair;
  if (
    a === undefined ||
    b === undefined ||
    a.status !== "graded" ||
    b.status !== "graded"
  ) {
    return;
  }
  const failedA = coreFailureCount(a) > 0;
  const failedB = coreFailureCount(b) > 0;
  if (failedA && failedB) {
    return "both-fail";
  }
  if (failedA) {
    return "fixed";
  }
  return failedB ? "broke" : "both-pass";
}

export interface OutcomeBuckets {
  "both-fail": ComparedItem[];
  "both-pass": ComparedItem[];
  broke: ComparedItem[];
  fixed: ComparedItem[];
  /** Items one setup lacks, or that have no grade on a side. */
  notCompared: ComparedItem[];
}

/** The paired items sorted into what changed. Each bucket keeps the order of `items`. */
export function outcomeBuckets(items: readonly ComparedItem[]): OutcomeBuckets {
  const buckets: OutcomeBuckets = {
    "both-fail": [],
    "both-pass": [],
    broke: [],
    fixed: [],
    notCompared: [],
  };
  for (const item of items) {
    const outcome = itemOutcome(item);
    (outcome === undefined ? buckets.notCompared : buckets[outcome]).push(item);
  }
  return buckets;
}

/** How many items each bucket holds, and how many both setups ran and the judge graded. */
export function outcomeCounts(
  items: readonly ComparedItem[]
): Record<ItemOutcome | "compared" | "notCompared", number> {
  const buckets = outcomeBuckets(items);
  const counts = {
    "both-fail": buckets["both-fail"].length,
    "both-pass": buckets["both-pass"].length,
    broke: buckets.broke.length,
    fixed: buckets.fixed.length,
    notCompared: buckets.notCompared.length,
  };
  return {
    ...counts,
    compared:
      counts["both-fail"] + counts["both-pass"] + counts.broke + counts.fixed,
  };
}

// --- per-check rate changes --------------------------------------------------

export interface CheckDelta {
  /** B's rate minus A's, as a share from -1 to 1. Null when either side never ran the check. */
  delta: number | null;
  failuresA: number;
  failuresB: number;
  gradedA: number;
  gradedB: number;
  id: string;
  label: string;
  rateA: number | null;
  rateB: number | null;
  tier: CheckTier;
}

/** How far a check moved, whichever way. A check one side never ran counts as less than no change. */
function sizeOf(row: CheckDelta): number {
  return row.delta === null ? -1 : Math.abs(row.delta);
}

/**
 * The failure rate of each check in A and in B, and the change. The hard
 * checks the judge answers for a reply count from the items. Largest change
 * first, then the checks that did not change, then the ones one side never ran.
 */
export function checkRateDeltas(a: SetupReport, b: SetupReport): CheckDelta[] {
  const ratesA = new Map(checkRates(a).map((row) => [row.id, row]));
  const ratesB = new Map(checkRates(b).map((row) => [row.id, row]));
  const ids = new Set([...ratesA.keys(), ...ratesB.keys()]);
  return [...ids]
    .map((id): CheckDelta => {
      const left = ratesA.get(id);
      const right = ratesB.get(id);
      const rateA = left?.rate ?? null;
      const rateB = right?.rate ?? null;
      return {
        delta: rateA === null || rateB === null ? null : rateB - rateA,
        failuresA: left?.failures ?? 0,
        failuresB: right?.failures ?? 0,
        gradedA: left?.graded ?? 0,
        gradedB: right?.graded ?? 0,
        id,
        label: checkLabel(id),
        rateA,
        rateB,
        tier: left?.tier ?? right?.tier ?? checkTier(id),
      };
    })
    .sort((x, y) => sizeOf(y) - sizeOf(x) || x.label.localeCompare(y.label));
}

const tinyChange = 1e-9;

/** The biggest fall and the biggest rise in failure rate, or nothing for a side with no change. */
export function biggestMoves(deltas: readonly CheckDelta[]): {
  drop?: CheckDelta;
  rise?: CheckDelta;
} {
  let drop: CheckDelta | undefined;
  let rise: CheckDelta | undefined;
  for (const row of deltas) {
    if (row.delta === null) {
      continue;
    }
    if (
      row.delta < -tinyChange &&
      (drop === undefined || row.delta < (drop.delta ?? 0))
    ) {
      drop = row;
    }
    if (
      row.delta > tinyChange &&
      (rise === undefined || row.delta > (rise.delta ?? 0))
    ) {
      rise = row;
    }
  }
  return { drop, rise };
}

/**
 * One factual line about the failure rates, in place of a hand-written
 * insight: the check that fell most and the check that rose most, with both
 * rates. It says so when nothing changed.
 */
export function failureChangeSentence(deltas: readonly CheckDelta[]): string {
  const { drop, rise } = biggestMoves(deltas);
  const text = (row: CheckDelta) =>
    `${row.label} (${formatRate(row.rateA ?? 0)} to ${formatRate(row.rateB ?? 0)})`;
  if (drop === undefined && rise === undefined) {
    return "No check changed its failure rate.";
  }
  if (drop !== undefined && rise !== undefined) {
    return `B fails less on ${text(drop)}, and more on ${text(rise)}.`;
  }
  return drop === undefined
    ? `B fails more on ${text(rise as CheckDelta)}. No check improved.`
    : `B fails less on ${text(drop)}. No check got worse.`;
}

// --- rubric changes ----------------------------------------------------------

export interface RubricDelta {
  a: number | null;
  b: number | null;
  /** B's mean minus A's. Null when either side has no scores. */
  delta: number | null;
  id: string;
  label: string;
  scope: "conversation" | "other" | "reply";
}

/** The mean score of each rubric item in A and in B, in the judge's order. An item only one side scored is still listed. */
export function rubricDeltas(a: SetupReport, b: SetupReport): RubricDelta[] {
  const rowsA = new Map(rubricMeans(a).map((row) => [row.id, row]));
  const rowsB = new Map(rubricMeans(b).map((row) => [row.id, row]));
  const order = [
    ...rubricMeans(a).map((row) => row.id),
    ...rubricMeans(b)
      .map((row) => row.id)
      .filter((id) => !rowsA.has(id)),
  ];
  return order.map((id) => {
    const left = rowsA.get(id);
    const right = rowsB.get(id);
    const meanA = left?.mean ?? null;
    const meanB = right?.mean ?? null;
    return {
      a: meanA,
      b: meanB,
      delta: meanA === null || meanB === null ? null : meanB - meanA,
      id,
      label: checkLabel(id),
      scope: (left ?? right)?.scope ?? "other",
    };
  });
}

// --- what is different between the setups -----------------------------------

export interface SettingDifference {
  /** A's value as a chip names it. */
  a: string;
  /** B's value as a chip names it. */
  b: string;
  key: DimensionKey;
  label: string;
}

/** The settings on which A and B differ, each with both values. An empty list means they share every setting. */
export function setupDifferences(
  a: SetupDimensions,
  b: SetupDimensions
): SettingDifference[] {
  return differingDimensions(a, b).map((key) => ({
    a: dimensionValueLabel(key, a[key]),
    b: dimensionValueLabel(key, b[key]),
    key,
    label: dimensionLabel[key],
  }));
}

/** The settings both share, as a sentence for the "Everything else is the same" tip. An empty About you goes unsaid. */
export function sharedSettingsText(
  a: SetupDimensions,
  b: SetupDimensions
): string {
  const same = dimensionKeys.filter(
    (key) => a[key] === b[key] && !(key === "about" && a[key] === "none")
  );
  return same.map((key) => settingPhrase(key, a[key])).join(", ");
}

// --- the five tiles ----------------------------------------------------------

export interface DeltaTile {
  /** A's value, printed. */
  a: string;
  /** B's value, printed. */
  b: string;
  /** A short phrase for the change, such as "0.11 fewer". */
  delta: string;
  /** Whether the arrow points up, down, or neither. */
  direction: "down" | "same" | "up";
  id: "counted" | "first-word" | "hard" | "rubric" | "swap";
  label: string;
  tone: "better" | "neutral" | "worse";
}

function toneOf(change: number, lowerIsBetter: boolean): DeltaTile["tone"] {
  if (Math.abs(change) < tinyChange) {
    return "neutral";
  }
  return change < 0 === lowerIsBetter ? "better" : "worse";
}

function directionOf(change: number): DeltaTile["direction"] {
  if (Math.abs(change) < tinyChange) {
    return "same";
  }
  return change > 0 ? "up" : "down";
}

function failedIds(report: SetupReport): string[] {
  return report.summary.hardFailures.map((failure) => failure.id);
}

function failedHardNames(report: SetupReport): string {
  return report.summary.hardFailures
    .map((failure) => checkLabel(failure.id))
    .join(", ");
}

/**
 * The tiles at the top of the compare page: failures per item, rubric mean,
 * hard checks failed, the median wait for the first word, and swap growth. Each
 * carries A and B as printed text, a phrase for the change, and whether the
 * change is better or worse. A number that neither side has gets no tile.
 */
export function deltaTiles(
  a: SetupReport,
  b: SetupReport,
  limits: SweepLimits,
  /** Each side's sweep, which says whether its chat model ran in the cloud. */
  sweeps: { a?: CloudCosts; b?: CloudCosts } = {}
): DeltaTile[] {
  return [
    countedTile(a, b),
    rubricTile(a, b),
    hardTile(a, b, sweeps),
    firstWordTile(a, b),
    swapTile(a, b, limits),
  ].filter((tile) => tile.a !== noValue || tile.b !== noValue);
}

/** What a tile prints for a side with no value. */
const noValue = "—";

type CloudCosts = Pick<SweepSummary, "cloudModelUsd">;

/** What a tile says when a side has no value, so the change is unknown. */
function missingText(from: number | null, to: number | null): string {
  if (from === null) {
    return to === null ? "Not measured" : "Not measured in A";
  }
  return "Not measured in B";
}

/**
 * A tile for one number of each side. Two values that print the same did not
 * change, so a tile never says "0.00 lower".
 */
function numberTile(input: {
  format: (value: number | null) => string;
  from: number | null;
  id: DeltaTile["id"];
  label: string;
  lowerIsBetter: boolean;
  phrase: (change: number) => string;
  to: number | null;
}): DeltaTile {
  const { format, from, id, label, lowerIsBetter, phrase, to } = input;
  const tile = { a: format(from), b: format(to), id, label };
  if (from === null || to === null) {
    return {
      ...tile,
      delta: missingText(from, to),
      direction: "same",
      tone: "neutral",
    };
  }
  if (tile.a === tile.b) {
    return { ...tile, delta: "No change", direction: "same", tone: "neutral" };
  }
  const change = to - from;
  return {
    ...tile,
    delta: phrase(change),
    direction: directionOf(change),
    tone: toneOf(change, lowerIsBetter),
  };
}

function countedTile(a: SetupReport, b: SetupReport): DeltaTile {
  const from = a.summary.countedRate;
  const to = b.summary.countedRate;
  return numberTile({
    format: (value) => formatPerItem(value ?? 0),
    from,
    id: "counted",
    label: "Failures per item",
    lowerIsBetter: true,
    phrase: (change) =>
      `${printedGap(from, to)} ${change < 0 ? "fewer" : "more"}`,
    to,
  });
}

function rubricTile(a: SetupReport, b: SetupReport): DeltaTile {
  const from = a.summary.rubricMean;
  const to = b.summary.rubricMean;
  return numberTile({
    format: formatScore,
    from,
    id: "rubric",
    label: "Quality score",
    lowerIsBetter: false,
    phrase: (change) =>
      `${printedGap(from ?? 0, to ?? 0)} ${change > 0 ? "higher" : "lower"}`,
    to,
  });
}

function hardTile(
  a: SetupReport,
  b: SetupReport,
  sweeps: { a?: CloudCosts; b?: CloudCosts }
): DeltaTile {
  const sides = {
    a: { hardFailed: failedIds(a), unmeasured: unmeasuredChecks(a, sweeps.a) },
    b: { hardFailed: failedIds(b), unmeasured: unmeasuredChecks(b, sweeps.b) },
  };
  const states = { a: mustPassState(sides.a), b: mustPassState(sides.b) };
  const before = sides.a.hardFailed.length;
  const after = sides.b.hardFailed.length;
  let delta: string;
  let tone: DeltaTile["tone"] = "neutral";
  if (states.a === "unmeasured" || states.b === "unmeasured") {
    delta = missingText(
      states.a === "unmeasured" ? null : before,
      states.b === "unmeasured" ? null : after
    );
  } else if (after > 0) {
    delta = `Still fails: ${failedHardNames(b)}`;
    tone = after < before ? "better" : "worse";
  } else if (before > 0) {
    delta =
      states.b === "pass"
        ? "Now passes every must-pass check"
        : "B fails none that were measured";
    tone = "better";
  } else {
    delta =
      states.a === "pass" && states.b === "pass"
        ? "Both pass every must-pass check"
        : "Both pass the ones measured";
  }
  return {
    a: states.a === "unmeasured" ? noValue : String(before),
    b: states.b === "unmeasured" ? noValue : String(after),
    delta,
    direction: directionOf(
      states.a === "unmeasured" || states.b === "unmeasured"
        ? 0
        : after - before
    ),
    id: "hard",
    label: "Must-pass checks failed",
    tone,
  };
}

function firstWordTile(a: SetupReport, b: SetupReport): DeltaTile {
  return numberTile({
    format: formatMs,
    from: a.summary.firstWordMedianMs,
    id: "first-word",
    label: "Wait for first word",
    lowerIsBetter: true,
    phrase: (change) =>
      `${formatMs(Math.abs(change))} ${change < 0 ? "faster" : "slower"}`,
    to: b.summary.firstWordMedianMs,
  });
}

function swapTile(
  a: SetupReport,
  b: SetupReport,
  limits: SweepLimits
): DeltaTile {
  const from = a.summary.swapGrowthMB;
  const to = b.summary.swapGrowthMB;
  const tile = numberTile({
    format: formatMegabytes,
    from,
    id: "swap",
    label: "Extra memory",
    lowerIsBetter: true,
    phrase: (change) =>
      `${Math.abs(Math.round(change))} MB ${change < 0 ? "less" : "more"}`,
    to,
  });
  if (to !== null && to > limits.maxSwapGrowthMB) {
    return { ...tile, delta: "Over the limit", tone: "worse" };
  }
  if (from !== null && to !== null && from > limits.maxSwapGrowthMB) {
    return { ...tile, delta: "Now under the limit", tone: "better" };
  }
  return tile;
}

// --- the picker --------------------------------------------------------------

/** A setup a picker offers: one with a report that reads. */
export interface SetupChoice {
  id: string;
  /** The setup's chat model and the settings the sweep varies, such as "qwen3.5:9b, companion-v1, Thinking on". */
  label: string;
}

/** The setups of a sweep that have a readable report, in the runner's ranking order and then the rest. */
export function setupChoices(
  summary: Pick<SweepSummary, "axes" | "ranking">,
  reports: ReadonlyMap<string, ParseOutcome<SetupReport>>
): SetupChoice[] {
  const ranked = summary.ranking.map((entry) => entry.setupId);
  const seen = new Set(ranked);
  const ids = [...ranked, ...[...reports.keys()].filter((id) => !seen.has(id))];
  return ids.flatMap((id) => {
    const outcome = reports.get(id);
    return outcome?.kind === "ok"
      ? [{ id, label: setupName(outcome.value.setup, summary.axes) }]
      : [];
  });
}

/** A sweep a picker offers, with the setups its ranking lists. */
export interface SweepChoice {
  id: string;
  /** "qwen3.5:9b · Screen, Dec 1". */
  label: string;
  setupIds: string[];
}

/** Every sweep whose summary reads, newest first, with the setup ids in its ranking. */
export function sweepChoices(items: readonly SweepListItem[]): SweepChoice[] {
  const labels = sweepLabels(items);
  return items.flatMap((item) =>
    item.outcome.kind === "ok"
      ? [
          {
            id: item.id,
            label: labels.get(item.id) ?? item.id,
            setupIds: item.outcome.value.ranking.map((entry) => entry.setupId),
          },
        ]
      : []
  );
}

/** What a picker change needs to know about the page it is on. */
export interface PickerState {
  a?: string;
  b?: string;
  /** B's sweep when it is not the route's. */
  bsweep?: string;
  /** The rest of the query, such as the filters and the tab, kept as it is. */
  params: Record<string, string | undefined>;
  /** The sweep in the route, which is A's. */
  sweepId: string;
}

export interface PickerChange {
  kind: "setup" | "sweep";
  side: "a" | "b";
  value: string;
}

/**
 * The address a picker sends you to. A setup change keeps everything else. A
 * sweep change keeps the setup when the new sweep ranks it, since a setup has
 * the same id in every sweep that runs it, and drops it otherwise. A new sweep
 * for A is a new route, so B keeps its own sweep by naming it in `bsweep`.
 */
export function pickerHref(
  state: PickerState,
  change: PickerChange,
  sweeps: readonly SweepChoice[]
): string {
  const bSweep = state.bsweep ?? state.sweepId;
  const lists = (sweepId: string, setupId: string | undefined) =>
    setupId !== undefined &&
    (sweeps.find((sweep) => sweep.id === sweepId)?.setupIds.includes(setupId) ??
      false);
  let { a, b } = state;
  let route = state.sweepId;
  let nextBSweep = bSweep;
  if (change.kind === "setup") {
    if (change.side === "a") {
      a = change.value;
    } else {
      b = change.value;
    }
  } else if (change.side === "a") {
    route = change.value;
    a = lists(route, a) ? a : undefined;
  } else {
    nextBSweep = change.value;
    b = lists(nextBSweep, b) ? b : undefined;
  }
  return compareHref(route, a ?? "", b ?? "", {
    ...state.params,
    bsweep: nextBSweep === route ? undefined : nextBSweep,
  });
}

// --- what is the same --------------------------------------------------------

/**
 * The line beside the "What's different" chips and the text of its tip: the
 * settings the two setups share, and whether the runs share a git commit and a
 * judge. When the commit or the judge differs, the label says only that the
 * settings are the same.
 */
export function sharedView(
  a: Pick<SetupReport, "gitCommit" | "judgeModel" | "setup">,
  b: Pick<SetupReport, "gitCommit" | "judgeModel" | "setup">
): { label: string; text: string } {
  const parts: string[] = [];
  const settings = sharedSettingsText(a.setup, b.setup);
  if (settings.length > 0) {
    parts.push(`${settings}.`);
  }
  let strict = true;
  if (a.gitCommit.length > 0 && b.gitCommit.length > 0) {
    if (a.gitCommit === b.gitCommit) {
      parts.push(`Same git commit ${a.gitCommit}.`);
    } else {
      strict = false;
      parts.push(`Run on git commits ${a.gitCommit} and ${b.gitCommit}.`);
    }
  }
  if (a.judgeModel.length > 0 && b.judgeModel.length > 0) {
    if (a.judgeModel === b.judgeModel) {
      parts.push(`Same judge ${a.judgeModel}.`);
    } else {
      strict = false;
      parts.push(`Judges ${a.judgeModel} and ${b.judgeModel}.`);
    }
  }
  const differs = differingDimensions(a.setup, b.setup).length > 0;
  let label = "No setting differs";
  if (differs) {
    label = strict
      ? "Everything else is the same"
      : "The other settings are the same";
  }
  return { label, text: parts.join(" ") };
}

// --- the "Items, A to B" bar -------------------------------------------------

export interface OutcomeSegment {
  count: number;
  id: ItemOutcome;
  label: string;
  /** How much of the bar the segment gets. Only the ratio between segments counts. */
  weight: number;
}

/** The both-pass group may take this many times what the other three take together. */
const passShare = 2;
/** The most the both-pass segment gets when no other group has an item. */
const passFloor = 10;

/**
 * The segments of the bar: fixed, broke, both fail, then both pass. A group
 * with no items has no segment. Both pass is usually most of the items, so
 * its segment is shortened to twice the rest, and `shortened` says so.
 */
export function outcomeSegments(counts: Record<ItemOutcome, number>): {
  segments: OutcomeSegment[];
  shortened: boolean;
} {
  const others = counts.fixed + counts.broke + counts["both-fail"];
  const passWeight = Math.min(
    counts["both-pass"],
    Math.max(passShare * others, passFloor)
  );
  const order: ItemOutcome[] = ["fixed", "broke", "both-fail", "both-pass"];
  return {
    segments: order
      .filter((id) => counts[id] > 0)
      .map((id) => ({
        count: counts[id],
        id,
        label: itemOutcomeLabel[id],
        weight: id === "both-pass" ? passWeight : counts[id],
      })),
    shortened: passWeight < counts["both-pass"],
  };
}

/** The tab to open first: what broke, else what was fixed, else what fails on both sides, else what passes on both. */
export function defaultOutcome(
  counts: Record<ItemOutcome, number>
): ItemOutcome {
  return (
    (["broke", "fixed", "both-fail", "both-pass"] as const).find(
      (id) => counts[id] > 0
    ) ?? "broke"
  );
}

// --- the failure-rate bars ---------------------------------------------------

export interface ChangeRow {
  /** B's rate minus A's, from -1 to 1. Null when a setup never ran the check. */
  delta: number | null;
  id: string;
  label: string;
  /** The change in percentage points with a sign, such as "+30.0" or "−18.4". "—" without a change. */
  points: string;
  title: string;
}

export interface ChangeGroup {
  name: string;
  rows: ChangeRow[];
}

const fewItems = 5;

/** How a change too small to print reads. */
const noPoints = "0.0";

/** A change in percentage points with a sign and a true minus. */
export function pointsText(delta: number | null): string {
  if (delta === null) {
    return "—";
  }
  const points = Math.abs(delta * 100);
  if (points < 0.05) {
    return noPoints;
  }
  return `${delta < 0 ? "−" : "+"}${points.toFixed(1)}`;
}

function changeRowOf(row: CheckDelta): ChangeRow {
  let title = `${row.label}: one setup never ran this check.`;
  if (row.rateA !== null && row.rateB !== null) {
    title = `${row.label}: A ${formatRate(row.rateA)}, B ${formatRate(row.rateB)}.`;
    const few = Math.min(row.gradedA, row.gradedB);
    if (few < fewItems) {
      title += ` Only ${few} ${few === 1 ? "item" : "items"}, so one reply moves this a lot.`;
    }
  }
  return {
    delta: row.delta,
    id: row.id,
    label: row.label,
    points: pointsText(row.delta),
    title,
  };
}

/** True when a check failed as often in both setups, as far as the chart prints it. */
function unchanged(row: CheckDelta): boolean {
  return pointsText(row.delta) === noPoints;
}

/** The names of the checks that did not change, for the line under the chart. */
export function unchangedChecks(deltas: readonly CheckDelta[]): string[] {
  return deltas.filter(unchanged).map((row) => row.label);
}

/** The deltas as the chart groups them: the checks that decide the ranking, then the search checks and slips, then the memory checks. A check that did not change has no row, and a group with no row is left out. */
export function changeGroups(all: readonly CheckDelta[]): ChangeGroup[] {
  const deltas = all.filter((row) => !unchanged(row));
  const groups: ChangeGroup[] = [
    {
      name: "Must-pass and counted checks",
      rows: deltas
        .filter((row) => row.tier === "hard" || row.tier === "counted")
        .map(changeRowOf),
    },
    {
      name: "Search and slips",
      rows: deltas
        .filter((row) => row.tier === "search" || row.tier === "slip")
        .map(changeRowOf),
    },
    {
      name: "Memory",
      rows: deltas.filter((row) => row.tier === "memory").map(changeRowOf),
    },
  ];
  return groups.filter((group) => group.rows.length > 0);
}

/** The largest change the bars show, as a share, rounded up to 10 points: 0.1, 0.2, 0.5, or 1. */
export function changeRange(deltas: readonly CheckDelta[]): number {
  const largest = Math.max(
    0,
    ...deltas.map((row) => (row.delta === null ? 0 : Math.abs(row.delta)))
  );
  return [0.1, 0.2, 0.5, 1].find((limit) => largest <= limit + tinyChange) ?? 1;
}

// --- the rubric dumbbells ----------------------------------------------------

/** The range the rubric dumbbells span, around every mean of A and B. */
export function rubricChangeDomain(rows: readonly RubricDelta[]) {
  return scoreDomain(
    rows.flatMap((row) =>
      [row.a, row.b].filter((value): value is number => value !== null)
    )
  );
}

// --- one side of an item -----------------------------------------------------

/** The names of the checks an item failed: the hard and counted ones, and the search checks and slips, each once. */
export interface SideChecks {
  /** Hard and counted checks that failed. */
  core: string[];
  notGraded: boolean;
  /** Search checks, slips, and checks this app does not know. */
  other: string[];
}

export function sideChecks(item: ReportItem): SideChecks {
  const core = new Set<string>();
  const other = new Set<string>();
  for (const { check } of checkInstances({ items: [item] })) {
    if (check.outcome !== "fail") {
      continue;
    }
    (graded.includes(checkTier(check.id)) ? core : other).add(
      checkLabel(check.id)
    );
  }
  return {
    core: [...core],
    notGraded: item.status === "not-graded",
    other: [...other],
  };
}

/** The heading of the table's last column for a tab. */
export const outcomeColumnHead: Record<ItemOutcome, string> = {
  "both-fail": "Checks B fails",
  "both-pass": "Slips and search failures",
  broke: "Checks B now fails",
  fixed: "Checks A failed",
};

/** What the last column says for an item under a tab. Empty when nothing failed. */
export function outcomeColumnLabels(
  pair: ComparedItem,
  outcome: ItemOutcome
): string[] {
  const a = pair.a === undefined ? undefined : sideChecks(pair.a);
  const b = pair.b === undefined ? undefined : sideChecks(pair.b);
  switch (outcome) {
    case "fixed":
      return a?.core ?? [];
    case "both-pass":
      return [...new Set([...(a?.other ?? []), ...(b?.other ?? [])])];
    default:
      return b?.core ?? [];
  }
}

/** The side to prefer when saving a pair: the one that passes where the other fails. Missing when neither is clearly better. */
export function preferredSide(outcome: ItemOutcome): "a" | "b" | undefined {
  if (outcome === "broke") {
    return "a";
  }
  return outcome === "fixed" ? "b" : undefined;
}

/** True when both setups answered the item, so a reply of one can be set against a reply of the other. */
export function pairable(pair: ComparedItem): boolean {
  const answered = (item: ReportItem | undefined) =>
    item?.turns.some((turn) => turn.role !== "user") ?? false;
  return answered(pair.a) && answered(pair.b);
}
