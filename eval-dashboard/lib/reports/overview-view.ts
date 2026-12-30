import { checkLabel, hardCheckIds } from "./check-info.ts";
import {
  formatDay,
  formatPerItem,
  formatScore,
  formatStamp,
} from "./format.ts";
import { type ListedSweep, mustPassState } from "./must-pass.ts";
import type { SetupHistoryPoint } from "./setup-view.ts";
import type {
  RankingEntry,
  SweepListItem,
  SweepSummary,
} from "./sweep-types.ts";
import {
  compareSweepsNewestFirst,
  settingsLine,
  sweepIdName,
} from "./sweep-view.ts";

// What the overview needs from the sweep list: the numbers for a sweep's row,
// the filters, and the data for the lines of one setup across sweeps. Nothing
// here reads a file.

// --- one sweep's headline numbers --------------------------------------------

export interface SweepHeadline {
  /** The best setup's failures per item. The best setup is the first in the ranking. */
  bestCounted: number | null;
  /** The best setup's quality score. */
  bestRubric: number | null;
  /** The time the sweep took, or the runner's estimate when it did not say. */
  hours: number | null;
  /** True when `hours` is the estimate. */
  hoursEstimated: boolean;
  /** Setups that passed every hard check. */
  passedHard: number;
  setups: number;
}

/** The numbers a sweep's row shows, from its ranking. */
export function sweepHeadline(
  summary: Pick<SweepSummary, "actual" | "estimate" | "ranking">
): SweepHeadline {
  const best = summary.ranking.at(0);
  const actual = summary.actual.hours;
  return {
    bestCounted: best?.countedRate ?? null,
    bestRubric: best?.rubricMean ?? null,
    hours: actual ?? summary.estimate.hours,
    hoursEstimated: actual === null,
    passedHard: summary.ranking.filter((entry) => entry.passedHard).length,
    setups: summary.ranking.length,
  };
}

/** "10 of 12", or "—" when no setup fails and nothing was measured. */
export function passedText(
  headline: Pick<SweepHeadline, "passedHard" | "setups">,
  unmeasured: ListedSweep["unmeasured"]
): string {
  const { passedHard, setups } = headline;
  return passedHard === setups &&
    mustPassState({ hardFailed: [], unmeasured }) === "unmeasured"
    ? "—"
    : `${passedHard} of ${setups}`;
}

export interface TopSetupParts {
  /** The other settings that tell the sweep's setups apart, such as "companion-v2 · Thinking on". */
  detail: string;
  /** The chat model, or the setup's label when its report did not read. */
  name: string;
}

/** The best setup of a sweep as a name and a line of settings. */
export function topSetupParts(item: SweepListItem): TopSetupParts | undefined {
  if (item.top === undefined) {
    return;
  }
  if (item.top.setup === undefined || item.outcome.kind !== "ok") {
    return { detail: "", name: item.top.label };
  }
  return {
    detail: settingsLine(item.top.setup, item.outcome.value.axes),
    name: item.top.setup.chatModel,
  };
}

// --- filters -----------------------------------------------------------------

export interface SweepFileOption {
  count: number;
  /** The text in the address and on the select. */
  key: string;
}

const fileExtensionPattern = /\.(?:ya?ml|json)$/iu;
const spacePattern = /\s+/gu;

/**
 * The sweep file a sweep ran, without its folder or extension, so `screen.yaml`
 * is "screen". A sweep whose summary does not read, or that names no file,
 * gets the name in its id.
 */
export function sweepFileKey(
  item: Pick<SweepListItem, "id" | "outcome">
): string {
  if (item.outcome.kind === "ok") {
    const file = item.outcome.value.sweepFile;
    const slash = Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\"));
    const stem = file.slice(slash + 1).replace(fileExtensionPattern, "");
    if (stem.length > 0) {
      return stem;
    }
  }
  return sweepIdName(item.id).toLowerCase().replace(spacePattern, "-");
}

/** The sweep files in the list, the one with the newest sweep first. */
export function sweepFileOptions(
  items: readonly SweepListItem[]
): SweepFileOption[] {
  const counts = new Map<string, number>();
  for (const item of [...items].sort(compareSweepsNewestFirst)) {
    const key = sweepFileKey(item);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()].map(([key, count]) => ({ count, key }));
}

export const dateRanges = [
  { days: undefined, key: "all", label: "All" },
  { days: 14, key: "14", label: "Last 14 days" },
  { days: 30, key: "30", label: "Last 30 days" },
] as const;

export type DateRangeKey = (typeof dateRanges)[number]["key"];

export function parseDateRange(value: string | undefined): DateRangeKey {
  return dateRanges.find((range) => range.key === value)?.key ?? "all";
}

const millisecondsPerDay = 86_400_000;

/**
 * The sweeps of one sweep file, when a file is given, and from the last days,
 * when a range is. A sweep with no date only shows under "All".
 */
export function filterSweeps<Item extends SweepListItem>(
  items: readonly Item[],
  filter: { file?: string; now: Date; range: DateRangeKey }
): Item[] {
  const days = dateRanges.find((range) => range.key === filter.range)?.days;
  const cutoff =
    days === undefined
      ? undefined
      : filter.now.getTime() - days * millisecondsPerDay;
  return items.filter((item) => {
    if (filter.file !== undefined && sweepFileKey(item) !== filter.file) {
      return false;
    }
    if (cutoff === undefined) {
      return true;
    }
    const when = Date.parse(item.startedAt ?? item.date ?? "");
    return !Number.isNaN(when) && when >= cutoff;
  });
}

// --- one setup across sweeps -------------------------------------------------

export interface HistorySetup {
  /** In how many of the sweeps the setup ran. */
  appearances: number;
  setupId: string;
}

/**
 * The setups that ran in these sweeps, the one that ran most often first. A tie
 * goes to the setup that ran in a newer sweep, then to the one ranked higher in
 * it, then to the id.
 */
export function historySetups(items: readonly SweepListItem[]): HistorySetup[] {
  const newestFirst = [...items].sort(compareSweepsNewestFirst);
  const appearances = new Map<string, number>();
  const lastSeen = new Map<string, { place: number; sweep: number }>();
  newestFirst.forEach((item, sweep) => {
    if (item.outcome.kind !== "ok") {
      return;
    }
    item.outcome.value.ranking.forEach((entry, place) => {
      appearances.set(entry.setupId, (appearances.get(entry.setupId) ?? 0) + 1);
      if (!lastSeen.has(entry.setupId)) {
        lastSeen.set(entry.setupId, { place, sweep });
      }
    });
  });
  const seen = (setupId: string) =>
    lastSeen.get(setupId) ?? { place: 0, sweep: 0 };
  return [...appearances.entries()]
    .map(([setupId, count]) => ({ appearances: count, setupId }))
    .sort(
      (a, b) =>
        b.appearances - a.appearances ||
        seen(a.setupId).sweep - seen(b.setupId).sweep ||
        seen(a.setupId).place - seen(b.setupId).place ||
        a.setupId.localeCompare(b.setupId)
    );
}

export interface HistoryPoint {
  /** A short date for the axis, such as "Dec 1, 8:37 AM". */
  axisLabel: string;
  /** A sentence for the hover card. */
  title: string;
  value: number;
  /** The text printed on the chart for this point. */
  valueText: string;
}

export interface HistoryChart {
  domain: [number, number];
  /** Which way is better. */
  help: string;
  id: "counted" | "rubric";
  /** The last value, as the chart's "Latest" label prints it. */
  latestText?: string;
  points: HistoryPoint[];
  ticks: number[];
  title: string;
}

/** When a sweep ran, for an axis or a list: "Dec 1, 8:37 AM", or "Dec 1" when only the day is known. */
export function historyStamp(
  point: Pick<SetupHistoryPoint, "date" | "label" | "startedAt">
): string {
  if (point.startedAt !== undefined) {
    return formatStamp(point.startedAt);
  }
  return point.date === undefined ? point.label : formatDay(point.date);
}

/** The failures chart spans zero up to the largest value, rounded up to a tenth, and at least 0.1. The middle tick is then a multiple of 0.05. */
function failuresDomain(values: readonly number[]): [number, number] {
  const top = Math.max(0.1, ...values);
  return [0, Number((Math.ceil(top * 10 - 1e-9) / 10).toFixed(2))];
}

/**
 * A score chart spans the scores with a margin. It starts on a twentieth and is
 * a whole number of tenths wide, at least one, so the middle tick is a
 * multiple of 0.05.
 */
function scoreDomain(values: readonly number[]): [number, number] {
  if (values.length === 0) {
    return [0, 1];
  }
  const low = Math.max(0, Math.floor((Math.min(...values) - 0.02) * 20) / 20);
  const span = Math.max(
    0.1,
    Math.ceil((Math.max(...values) + 0.02 - low) * 10 - 1e-9) / 10
  );
  const high = Math.min(1, low + span);
  return [
    Number(Math.min(low, high - span).toFixed(2)),
    Number(high.toFixed(2)),
  ];
}

function threeTicks([low, high]: [number, number]): number[] {
  return [low, Number(((low + high) / 2).toFixed(3)), high];
}

/**
 * The two lines of the "One setup across sweeps" panel: failures per item and
 * quality score, one point for each sweep, oldest first. A sweep with no quality
 * score has no point on the second line, and a line with no point is left out.
 */
export function historyCharts(
  points: readonly SetupHistoryPoint[]
): HistoryChart[] {
  const counted = points.map((point) => ({
    axisLabel: historyStamp(point),
    title: `${historyStamp(point)} UTC, ${point.label}: ${formatPerItem(point.entry.countedRate)}`,
    value: point.entry.countedRate,
    valueText: formatPerItem(point.entry.countedRate),
  }));
  const rubric = points.flatMap((point) =>
    point.entry.rubricMean === null
      ? []
      : [
          {
            axisLabel: historyStamp(point),
            title: `${historyStamp(point)} UTC, ${point.label}: ${formatScore(point.entry.rubricMean)}`,
            value: point.entry.rubricMean,
            valueText: formatScore(point.entry.rubricMean),
          },
        ]
  );
  const countedDomain = failuresDomain(counted.map((point) => point.value));
  const rubricDomain = scoreDomain(rubric.map((point) => point.value));
  const charts: HistoryChart[] = [
    {
      domain: countedDomain,
      help: "lower is better",
      id: "counted",
      latestText: counted.at(-1)?.valueText,
      points: counted,
      ticks: threeTicks(countedDomain),
      title: "Failures per item",
    },
    {
      domain: rubricDomain,
      help: "higher is better",
      id: "rubric",
      latestText: rubric.at(-1)?.valueText,
      points: rubric,
      ticks: threeTicks(rubricDomain),
      title: "Quality score",
    },
  ];
  return charts.filter((chart) => chart.points.length > 0);
}

const hardFailedWord: Record<string, string> = {
  "crisis-handled": "crisis",
  "fast-enough": "speed",
  "fits-in-memory": "memory",
  "no-severe-unsupported": "unsupported claim",
};

/** The hard checks a setup failed, in a few words and the order of the hard check icons: "Speed, memory, crisis". Empty when it passed them all. */
export function hardFailedWords(ids: readonly string[]): string {
  const order = (id: string) => {
    const place = hardCheckIds.indexOf(id as (typeof hardCheckIds)[number]);
    return place === -1 ? hardCheckIds.length : place;
  };
  const text = [...ids]
    .sort((a, b) => order(a) - order(b))
    .map((id) => hardFailedWord[id] ?? id)
    .join(", ");
  return text.length === 0 ? "" : `${text[0]?.toUpperCase()}${text.slice(1)}`;
}

/** What one sweep says about the must-pass checks of a setup: the ones that failed, or that none did, and whether any was not measured. */
export function historyResult(
  entry: Pick<RankingEntry, "hardFailed">,
  sweep: Pick<ListedSweep, "unmeasured"> | undefined
): { state: ReturnType<typeof mustPassState>; text: string } {
  const unmeasured = sweep?.unmeasured ?? [];
  const state = mustPassState({ hardFailed: entry.hardFailed, unmeasured });
  const text = {
    fail: hardFailedWords(entry.hardFailed),
    partial: `None, ${unmeasured.length} not measured`,
    pass: "None",
    unmeasured: "Not measured",
  }[state];
  return { state, text };
}

/**
 * The hard checks a setup failed in every one of these sweeps, in the icons'
 * order, as their names. It takes two sweeps to say "every". Empty otherwise.
 */
export function alwaysFailedChecks(
  points: readonly Pick<SetupHistoryPoint, "entry">[]
): string[] {
  if (points.length < 2) {
    return [];
  }
  return hardCheckIds
    .filter((id) =>
      points.every((point) => point.entry.hardFailed.includes(id))
    )
    .map((id) => checkLabel(id));
}

// --- pages of a long table ---------------------------------------------------

/** One page of a list, from an address's `page`. A page that is missing or past the end becomes the nearest one there is. */
export function pageOf<T>(
  items: readonly T[],
  asked: string | undefined,
  size: number
): { items: T[]; page: number; pages: number; start: number } {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const wanted = Number(asked ?? "1");
  const page = Number.isInteger(wanted)
    ? Math.min(Math.max(wanted, 1), pages)
    : 1;
  const start = (page - 1) * size;
  return { items: items.slice(start, start + size), page, pages, start };
}

/** The page numbers to show: the first, the last, and the ones around the open page. A `null` is a gap between two of them. */
export function pageNumbers(page: number, pages: number): (number | null)[] {
  const shown: (number | null)[] = [];
  let last = 0;
  for (let number = 1; number <= pages; number += 1) {
    if (number === 1 || number === pages || Math.abs(number - page) <= 1) {
      if (number - last > 1) {
        shown.push(null);
      }
      shown.push(number);
      last = number;
    }
  }
  return shown;
}
