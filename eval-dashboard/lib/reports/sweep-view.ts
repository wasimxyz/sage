import {
  checkLabel,
  checkTier,
  type HardCheckId,
  hardCheckHelp,
  hardCheckIds,
} from "./check-info.ts";
import {
  formatDay,
  formatMs,
  formatRate,
  formatScore,
  formatUsd,
} from "./format.ts";
import {
  type Cloud,
  type DimensionKey,
  dimensionKeys,
  type HardFailure,
  type ParseOutcome,
  type RankingEntry,
  type ReportItem,
  type SetupDimensions,
  type SetupReport,
  type SweepAxes,
  type SweepListItem,
  type SweepSummary,
} from "./sweep-types.ts";

export const dimensionLabel: Record<DimensionKey, string> = {
  about: "About you",
  chatModel: "Chat model",
  contextLength: "Context length",
  dreamPrompt: "Dream prompt",
  embedModel: "Embed model",
  memory: "Memory",
  prompt: "Chat prompt",
  summaryModel: "Summary model",
  thinking: "Thinking",
};

const labelPrefix: Record<DimensionKey, string> = {
  about: "About you ",
  chatModel: "",
  contextLength: "context ",
  dreamPrompt: "Dream prompt ",
  embedModel: "embed ",
  memory: "memory ",
  prompt: "",
  summaryModel: "summary ",
  thinking: "thinking ",
};

const defaultLabelKeys: DimensionKey[] = ["chatModel", "prompt"];
const sweepDatePattern = /^(\d{4}-\d{2}-\d{2})(?![0-9])/u;

/** The dimensions that take more than one value in the sweep. */
export function varyingDimensions(axes: SweepAxes): DimensionKey[] {
  const varying = dimensionKeys.filter((key) => (axes[key]?.length ?? 0) > 1);
  return varying.length > 0 ? varying : defaultLabelKeys;
}

/** A short name for a setup: only the dimensions worth telling apart. */
export function setupLabel(
  setup: SetupDimensions,
  keys: readonly DimensionKey[] = defaultLabelKeys
): string {
  return keys.map((key) => `${labelPrefix[key]}${setup[key]}`).join(" · ");
}

/**
 * The day a sweep ran. The runner puts the date first in the sweep id. A file
 * time covers an id without one.
 */
export function sweepDateIso(
  sweepId: string,
  fileTime?: string
): string | undefined {
  const day = sweepDatePattern.exec(sweepId)?.[1];
  if (
    day !== undefined &&
    !Number.isNaN(new Date(`${day}T00:00:00Z`).getTime())
  ) {
    return `${day}T00:00:00Z`;
  }
  if (fileTime !== undefined && !Number.isNaN(new Date(fileTime).getTime())) {
    return fileTime;
  }
}

export function sweepHref(sweepId: string): string {
  return `/sweeps/${encodeURIComponent(sweepId)}`;
}

export function setupHref(sweepId: string, setupId: string): string {
  return `${sweepHref(sweepId)}/setups/${encodeURIComponent(setupId)}`;
}

/** The conversation reader for one item of a setup. */
export function itemHref(
  sweepId: string,
  setupId: string,
  item: { itemId: string; repeat: number }
): string {
  const query = new URLSearchParams({
    id: item.itemId,
    repeat: String(item.repeat),
  });
  return `${setupHref(sweepId, setupId)}/item?${query.toString()}`;
}

/** The Dream accuracy page for a setup, for one person when named, and only the sources with claims when asked. */
export function dreamHref(
  sweepId: string,
  setupId: string,
  person?: string,
  claimsOnly = false
): string {
  const base = `${setupHref(sweepId, setupId)}/dream`;
  const query = new URLSearchParams();
  if (person !== undefined) {
    query.set("person", person);
  }
  if (claimsOnly) {
    query.set("claims", "1");
  }
  const text = query.toString();
  return text.length === 0 ? base : `${base}?${text}`;
}

/** The side-by-side page. The filters are the compare page's own query. */
export function compareHref(
  sweepId: string,
  a: string,
  b: string,
  filters: Record<string, string | undefined> = {}
): string {
  const query = new URLSearchParams({ a, b });
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value.length > 0) {
      query.set(key, value);
    }
  }
  return `${sweepHref(sweepId)}/compare?${query.toString()}`;
}

/** A route parameter, decoded when it is still percent-encoded. */
export function decodeParam(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** How many checks failed in an item, including the checks on its turns. */
export function failedCheckCount(item: ReportItem): number {
  const failed = (checks: readonly { outcome: string }[]) =>
    checks.filter((check) => check.outcome === "fail").length;
  return (
    failed(item.checks) +
    item.turns.reduce((sum, turn) => sum + failed(turn.checks), 0)
  );
}

export type SetupReportState = "invalid" | "missing" | "ok" | "unsupported";

export interface RankingRow {
  costUsd: number | null;
  entry: RankingEntry;
  /** The hard checks that failed, with the count and detail when the report is there. */
  hardFailures: Pick<HardFailure, "count" | "detail" | "id">[];
  label: string;
  /** Items the judge did not grade, when the report is there. */
  notGraded: number | null;
  p90Ms: number | null;
  rank: number;
  /** The setup's settings, when its report is there. */
  setup?: SetupDimensions;
  state: SetupReportState;
  swapGrowthMB: number | null;
}

/** One row per ranking entry, in the runner's order. */
export function rankingRows(
  summary: SweepSummary,
  reports: ReadonlyMap<string, ParseOutcome<SetupReport>>
): RankingRow[] {
  const keys = varyingDimensions(summary.axes);
  return summary.ranking.map((entry, index) => {
    const outcome = reports.get(entry.setupId);
    const report = outcome?.kind === "ok" ? outcome.value : undefined;
    return {
      costUsd: report?.summary.costUsd ?? null,
      entry,
      hardFailures:
        report === undefined
          ? entry.hardFailed.map((id) => ({ count: 0, detail: "", id }))
          : report.summary.hardFailures,
      label:
        report === undefined ? entry.setupId : setupLabel(report.setup, keys),
      notGraded: report?.summary.notGraded ?? null,
      p90Ms: report?.summary.firstWordP90Ms ?? null,
      rank: index + 1,
      setup: report?.setup,
      state: outcome?.kind ?? "missing",
      swapGrowthMB: report?.summary.swapGrowthMB ?? null,
    };
  });
}

export const rankingSortKeys = [
  "rank",
  "hard",
  "counted",
  "rubric",
  "spread",
  "median",
  "p90",
  "swap",
  "cost",
  "graded",
] as const;

export type RankingSortKey = (typeof rankingSortKeys)[number];
export type SortDirection = "asc" | "desc";

export interface RankingSort {
  dir: SortDirection;
  key: RankingSortKey;
}

/** The direction a column starts in: the best value first. */
const defaultDirections: Record<RankingSortKey, SortDirection> = {
  cost: "asc",
  counted: "asc",
  graded: "asc",
  hard: "asc",
  median: "asc",
  p90: "asc",
  rank: "asc",
  rubric: "desc",
  spread: "asc",
  swap: "asc",
};

export const defaultRankingSort: RankingSort = { dir: "asc", key: "rank" };

export function defaultDirection(key: RankingSortKey): SortDirection {
  return defaultDirections[key];
}

/** Reads `?sort=` and `?dir=`. Anything unknown gives the runner's order. */
export function parseRankingSort(
  sort: string | undefined,
  dir: string | undefined
): RankingSort {
  const key = rankingSortKeys.find((candidate) => candidate === sort);
  if (key === undefined) {
    return defaultRankingSort;
  }
  if (dir === "asc" || dir === "desc") {
    return { dir, key };
  }
  return { dir: defaultDirections[key], key };
}

function sortValue(row: RankingRow, key: RankingSortKey): number | null {
  switch (key) {
    case "rank":
      return row.rank;
    case "hard":
      return row.entry.hardFailed.length;
    case "counted":
      return row.entry.countedRate;
    case "rubric":
      return row.entry.rubricMean;
    case "spread":
      return row.entry.spread;
    case "median":
      return row.entry.firstWordMedianMs;
    case "p90":
      return row.p90Ms;
    case "swap":
      return row.swapGrowthMB;
    case "cost":
      return row.costUsd;
    case "graded":
      return row.entry.incomplete ? 1 : 0;
    default:
      return null;
  }
}

/** A sorted copy. A missing value goes last in either direction, and ties keep the runner's order. */
export function sortRankingRows(
  rows: readonly RankingRow[],
  sort: RankingSort
): RankingRow[] {
  const sign = sort.dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const left = sortValue(a, sort.key);
    const right = sortValue(b, sort.key);
    if (left === null || right === null) {
      if (left === right) {
        return a.rank - b.rank;
      }
      return left === null ? 1 : -1;
    }
    return sign * (left - right) || a.rank - b.rank;
  });
}

/**
 * The sweep page sorted as asked, with the measure of "What each setting
 * changes" when it is not the first. The runner's order and the rubric mean
 * have no query.
 */
export function rankingSortHref(
  sweepId: string,
  sort: RankingSort,
  metric: EffectMetric = "rubric"
): string {
  const query = new URLSearchParams();
  if (
    sort.key !== defaultRankingSort.key ||
    sort.dir !== defaultRankingSort.dir
  ) {
    query.set("dir", sort.dir);
    query.set("sort", sort.key);
  }
  if (metric !== "rubric") {
    query.set("metric", metric);
  }
  const text = query.toString();
  return text.length === 0
    ? sweepHref(sweepId)
    : `${sweepHref(sweepId)}?${text}`;
}

/** What a click on a column header asks for: the other direction on the sorted column, the best-first direction on another. */
export function nextRankingSort(
  current: RankingSort,
  key: RankingSortKey
): RankingSort {
  if (current.key !== key) {
    return { dir: defaultDirections[key], key };
  }
  return { dir: current.dir === "asc" ? "desc" : "asc", key };
}

/** Newest first. A sweep with no date goes last, and ties break on the id. */
export function compareSweepsNewestFirst(
  a: { date?: string; id: string },
  b: { date?: string; id: string }
): number {
  if (a.date !== b.date) {
    if (a.date === undefined) {
      return 1;
    }
    if (b.date === undefined) {
      return -1;
    }
    return b.date.localeCompare(a.date);
  }
  return b.id.localeCompare(a.id);
}

// --- names and times ---------------------------------------------------------

const sweepStampPattern =
  /^(\d{4}-\d{2}-\d{2})T(\d{2})(\d{2})(\d{2})Z(?![0-9])/u;
const sweepIdPrefixPattern = /^\d{4}-\d{2}-\d{2}(?:T\d{6}Z)?-?/u;
const sweepFileExtensionPattern = /\.(?:ya?ml|json)$/iu;
const wordSeparatorPattern = /[-_]+/gu;

/**
 * The moment a sweep started, when its id says it: `2026-11-10T031500Z-smoke`
 * starts at 03:15:00 UTC. An id with only a date has no start time, so the
 * result is undefined and `sweepDateIso` gives the day.
 */
export function sweepStartedAt(sweepId: string): string | undefined {
  const match = sweepStampPattern.exec(sweepId);
  if (match === null) {
    return;
  }
  const iso = `${match[1]}T${match[2]}:${match[3]}:${match[4]}Z`;
  const moment = new Date(iso);
  // A day such as Feb 30 rolls over to the next month, so the round trip must match.
  return Number.isNaN(moment.getTime()) ||
    `${moment.toISOString().slice(0, 19)}Z` !== iso
    ? undefined
    : iso;
}

function capitalize(text: string): string {
  return text.length === 0 ? text : `${text[0]?.toUpperCase()}${text.slice(1)}`;
}

function nameOf(raw: string): string {
  return capitalize(raw.replace(wordSeparatorPattern, " ").trim());
}

/** The sweep's name from its id: the text after the date and time. */
export function sweepIdName(sweepId: string): string {
  const rest = sweepId.replace(sweepIdPrefixPattern, "");
  return nameOf(rest.length > 0 ? rest : sweepId);
}

/** A name for a sweep: its file without the extension, so `screen.yaml` is "Screen". An empty file name falls back to the id. */
export function sweepName(
  summary: Pick<SweepSummary, "sweepFile" | "sweepId">
): string {
  const slash = Math.max(
    summary.sweepFile.lastIndexOf("/"),
    summary.sweepFile.lastIndexOf("\\")
  );
  const file = summary.sweepFile
    .slice(slash + 1)
    .replace(sweepFileExtensionPattern, "");
  return file.length > 0 ? nameOf(file) : sweepIdName(summary.sweepId);
}

/** A sweep in a list: its name when the summary reads, else the name in its id. */
export function sweepListName(item: SweepListItem): string {
  return item.outcome.kind === "ok"
    ? sweepName(item.outcome.value)
    : sweepIdName(item.id);
}

/**
 * A short, unique name for each sweep, such as "Screen, Dec 1". A sweep that
 * shares its name and day with a newer one gets "(earlier)", and the one before
 * that "(earlier 2)".
 */
export function sweepLabels(
  items: readonly SweepListItem[]
): Map<string, string> {
  const seen = new Map<string, number>();
  const labels = new Map<string, string>();
  for (const item of [...items].sort(compareSweepsNewestFirst)) {
    const name = sweepListName(item);
    const base =
      item.date === undefined ? name : `${name}, ${formatDay(item.date)}`;
    const before = seen.get(base) ?? 0;
    seen.set(base, before + 1);
    let suffix = "";
    if (before === 1) {
      suffix = " (earlier)";
    } else if (before > 1) {
      suffix = ` (earlier ${before})`;
    }
    labels.set(item.id, `${base}${suffix}`);
  }
  return labels;
}

export interface RecentSweep {
  href: string;
  id: string;
  label: string;
}

/** The newest sweeps, as the sidebar lists them. */
export function recentSweeps(
  items: readonly SweepListItem[],
  count = 4
): RecentSweep[] {
  const labels = sweepLabels(items);
  return [...items]
    .sort(compareSweepsNewestFirst)
    .slice(0, count)
    .map((item) => ({
      href: sweepHref(item.id),
      id: item.id,
      label: labels.get(item.id) ?? item.id,
    }));
}

/**
 * A setup named for a list or a hover text: its chat model, then the other
 * settings the sweep varies, as in "qwen3.5:9b, companion-v2, Thinking on".
 */
export function setupName(setup: SetupDimensions, axes: SweepAxes): string {
  const others = varyingDimensions(axes)
    .filter((key) => key !== "chatModel")
    .map((key) => dimensionValueLabel(key, setup[key]));
  return [setup.chatModel, ...others].join(", ");
}

/** A setting's value as a chip or a row names it, such as "Thinking on" or "32k context". */
export function dimensionValueLabel(
  key: DimensionKey,
  value: string | number
): string {
  switch (key) {
    case "thinking":
      return `Thinking ${value}`;
    case "memory":
      return `Memory ${value}`;
    case "about":
      return `About you ${value}`;
    case "contextLength":
      return typeof value === "number"
        ? `${Math.round(value / 1024)}k context`
        : String(value);
    default:
      return String(value);
  }
}

/** A setting with its name, for a sentence: "Chat model qwen3.5:9b", "Thinking on", "32k context". */
export function settingPhrase(
  key: DimensionKey,
  value: string | number
): string {
  return key === "thinking" ||
    key === "memory" ||
    key === "about" ||
    key === "contextLength"
    ? dimensionValueLabel(key, value)
    : `${dimensionLabel[key]} ${value}`;
}

// --- cost --------------------------------------------------------------------

/** The name of the cost number. On the Claude plan it is priced as the API would bill it. */
export function costLabel(cloud: Cloud): string {
  return cloud === "claude" ? "Cost at API prices" : "Cost";
}

/** The same name for the middle of a sentence. */
export function costNoun(cloud: Cloud): string {
  return cloud === "claude" ? "cost at API prices" : "cost";
}

/** What the cost counts, for a help tip. */
export function costTip(cloud: Cloud): string {
  return cloud === "claude"
    ? "What the judge and the simulated user would cost at API prices. They ran on your Claude plan, so you did not pay this unless usage credits are on."
    : "What the judge and the simulated user cost on AI Gateway.";
}

/**
 * The cloud models' share of a sweep's cost, for its help tip. Empty when the
 * sweep named none. They ran where the judge did, so `costTip` covers them.
 */
export function cloudModelsCostTip(
  cloudModelUsd: Readonly<Record<string, number>>
): string {
  const entries = Object.entries(cloudModelUsd);
  if (entries.length === 0) {
    return "";
  }
  const parts = entries.map(([model, usd]) => `${formatUsd(usd)} for ${model}`);
  return `It also counts ${parts.join(" and ")} in Chat and Dream.`;
}

// --- settings every setup shares --------------------------------------------

export interface SharedSettings {
  /** Every shared setting, as sentences for a help tip. */
  long: string;
  /** A line for the ranking's header: the context length, memory, and Dream prompt. */
  short: string;
}

/**
 * The settings every setup of the sweep has in common: the ones the sweep file
 * gives one value. Missing when the file varies every setting or lists none.
 */
export function sharedSettings(
  summary: Pick<SweepSummary, "axes" | "repeats">
): SharedSettings | undefined {
  const single = (key: DimensionKey): string | number | undefined => {
    const values = summary.axes[key] ?? [];
    return values.length === 1 ? values[0] : undefined;
  };
  const shortParts: string[] = [];
  const longParts: string[] = [];
  const summaryModel = single("summaryModel");
  if (summaryModel !== undefined) {
    longParts.push(`Summary model ${summaryModel}.`);
  }
  const embedModel = single("embedModel");
  if (embedModel !== undefined) {
    longParts.push(`Embedding model ${embedModel}.`);
  }
  const dreamPrompt = single("dreamPrompt");
  if (dreamPrompt !== undefined) {
    shortParts.push(`Dream prompt ${dreamPrompt}`);
    longParts.push(`Dream prompt ${dreamPrompt}.`);
  }
  const contextLength = single("contextLength");
  if (contextLength !== undefined) {
    shortParts.unshift(dimensionValueLabel("contextLength", contextLength));
    longParts.push(
      typeof contextLength === "number"
        ? `Context length ${contextLength.toLocaleString("en-US")} tokens.`
        : `Context length ${contextLength}.`
    );
  }
  const memory = single("memory");
  if (memory !== undefined) {
    shortParts.splice(
      contextLength === undefined ? 0 : 1,
      0,
      `memory ${memory}`
    );
    longParts.push(`Memory ${memory}.`);
  }
  // About you is empty unless the sweep says otherwise, so only `all` is worth a word.
  const about = single("about");
  if (about !== undefined && about !== "none") {
    shortParts.push(dimensionValueLabel("about", about));
    longParts.push(`${dimensionValueLabel("about", about)}.`);
  }
  if (longParts.length === 0) {
    return;
  }
  if (summary.repeats !== null) {
    longParts.push(
      `${summary.repeats === 1 ? "One repeat" : `${summary.repeats} repeats`} per question.`
    );
  }
  return { long: longParts.join(" "), short: shortParts.join(", ") };
}

// --- hard checks -------------------------------------------------------------

export interface HardCheckState {
  id: HardCheckId;
  label: string;
  ok: boolean;
  /** Why it failed, when the report says. */
  reason: string;
  /** A sentence for the icon's tooltip. */
  title: string;
}

/** The four hard checks in their fixed order, passed or failed. A failure with no detail still reads as one. */
export function hardCheckStates(
  failures: readonly Pick<HardFailure, "detail" | "id">[]
): HardCheckState[] {
  return hardCheckIds.map((id) => {
    const failure = failures.find((candidate) => candidate.id === id);
    const label = checkLabel(id);
    const reason = failure?.detail ?? "";
    let title = `${label} passed`;
    if (failure !== undefined) {
      title =
        reason.length > 0 ? `${label} failed: ${reason}` : `${label} failed`;
    }
    return { id, label, ok: failure === undefined, reason, title };
  });
}

export interface HardCheckCount {
  help: string;
  id: HardCheckId;
  label: string;
  passed: number;
  total: number;
}

/** How many setups of the sweep passed each hard check, from the ranking. */
export function hardCheckPassCounts(
  summary: Pick<SweepSummary, "limits" | "ranking">
): HardCheckCount[] {
  const total = summary.ranking.length;
  return hardCheckIds.map((id) => ({
    help: hardCheckHelp(id, summary.limits),
    id,
    label: checkLabel(id),
    passed: summary.ranking.filter((entry) => !entry.hardFailed.includes(id))
      .length,
    total,
  }));
}

// --- the quality and speed chart ---------------------------------------------

/** The most colours a chart tells apart. A sixth value is the last colour; more repeat. */
export const seriesColorCount = 6;

export interface ScatterPoint {
  /** 0-based, for `series-1` to `series-6`. */
  colorIndex: number;
  /** The value of the colour axis for this setup, such as the prompt's name. */
  colorValue?: string;
  countedRate: number;
  hardFailed: string[];
  incomplete: boolean;
  label: string;
  model: string;
  passedHard: boolean;
  prompt: string;
  rank: number;
  rubricMean: number;
  setupId: string;
  thinking: string;
  /** The median wait for the first word, in seconds. */
  waitSeconds: number;
}

export interface ScatterChart {
  colorAxis?: DimensionKey;
  legend: { colorIndex: number; label: string; value: string }[];
  /** Setups left off because the report has no first-word median or no rubric mean. */
  omitted: number;
  points: ScatterPoint[];
  speedLimitSeconds: number;
  /** The axis ranges, rounded out so every point sits inside. */
  x: { max: number; min: number };
  y: { max: number; min: number };
}

/** The first axis that has more than one value, the prompt first. */
export function colorAxisOf(axes: SweepAxes): DimensionKey | undefined {
  const varying = dimensionKeys.filter((key) => (axes[key]?.length ?? 0) > 1);
  return varying.includes("prompt") ? "prompt" : varying[0];
}

function reportOf(
  reports: ReadonlyMap<string, ParseOutcome<SetupReport>>,
  setupId: string
): SetupReport | undefined {
  const outcome = reports.get(setupId);
  return outcome?.kind === "ok" ? outcome.value : undefined;
}

function niceCeil(value: number, step: number): number {
  return Math.ceil(value / step - 1e-9) * step;
}

function niceFloor(value: number, step: number): number {
  return Math.floor(value / step + 1e-9) * step;
}

/**
 * One point for each setup with both a first-word median and a rubric mean:
 * the wait across, the mean up. The colour is the value of the first axis that
 * varies, the prompt when it does. A filled point passes every hard check.
 */
export function scatterChart(
  summary: SweepSummary,
  reports: ReadonlyMap<string, ParseOutcome<SetupReport>>
): ScatterChart {
  const colorAxis = colorAxisOf(summary.axes);
  const values = colorAxis === undefined ? [] : (summary.axes[colorAxis] ?? []);
  const keys = varyingDimensions(summary.axes);
  const points: ScatterPoint[] = [];
  let omitted = 0;
  summary.ranking.forEach((entry, index) => {
    if (entry.firstWordMedianMs === null || entry.rubricMean === null) {
      omitted += 1;
      return;
    }
    const report = reportOf(reports, entry.setupId);
    const value =
      colorAxis === undefined || report === undefined
        ? undefined
        : String(report.setup[colorAxis]);
    const position =
      value === undefined
        ? -1
        : values.findIndex((candidate) => String(candidate) === value);
    points.push({
      colorIndex: position === -1 ? 0 : position % seriesColorCount,
      colorValue: value,
      countedRate: entry.countedRate,
      hardFailed: entry.hardFailed,
      incomplete: entry.incomplete,
      label:
        report === undefined ? entry.setupId : setupLabel(report.setup, keys),
      model: report?.setup.chatModel ?? "",
      passedHard: entry.passedHard,
      prompt: report?.setup.prompt ?? "",
      rank: index + 1,
      rubricMean: entry.rubricMean,
      setupId: entry.setupId,
      thinking: report?.setup.thinking ?? "",
      waitSeconds: entry.firstWordMedianMs / 1000,
    });
  });
  const waits = points.map((point) => point.waitSeconds);
  const means = points.map((point) => point.rubricMean);
  const limit = summary.limits.speedLimitSeconds;
  const xMax = niceCeil(Math.max(limit * 1.25, ...waits, 1), 10);
  const yLow = niceFloor(Math.min(...means, 1) - 0.02, 0.1);
  const yHigh = niceCeil(Math.max(...means, 0) + 0.02, 0.1);
  return {
    colorAxis,
    legend: values.map((value, position) => ({
      colorIndex: position % seriesColorCount,
      label: dimensionValueLabel(colorAxis ?? "prompt", value),
      value: String(value),
    })),
    omitted,
    points,
    speedLimitSeconds: limit,
    x: { max: xMax, min: 0 },
    y: {
      max: Math.min(1, Number(yHigh.toFixed(2))),
      min: Math.max(0, Number(yLow.toFixed(2))),
    },
  };
}

// --- what each setting changes -----------------------------------------------

export type EffectMetric = "counted" | "firstWord" | "rubric";

export const effectMetrics: {
  higherIsBetter: boolean;
  id: EffectMetric;
  label: string;
  note: string;
}[] = [
  {
    higherIsBetter: true,
    id: "rubric",
    label: "Rubric mean",
    note: "Rubric mean, higher is better",
  },
  {
    higherIsBetter: false,
    id: "counted",
    label: "Counted failures",
    note: "Counted failures, lower is better",
  },
  {
    higherIsBetter: false,
    id: "firstWord",
    label: "First word",
    note: "Median wait for the first word, lower is better",
  },
];

export function parseEffectMetric(value: string | undefined): EffectMetric {
  return effectMetrics.find((metric) => metric.id === value)?.id ?? "rubric";
}

/** A metric value as the chart prints it: a score, a rate, or seconds. */
export function effectValueText(metric: EffectMetric, value: number): string {
  if (metric === "rubric") {
    return formatScore(value);
  }
  return metric === "counted" ? formatRate(value) : `${value.toFixed(1)} s`;
}

export interface EffectRow {
  /** 0-based, for the prompt rows, which share the scatter's colours. */
  colorIndex?: number;
  dots: { setupId: string; value: number }[];
  label: string;
  /** The average of the dots. */
  mean: number;
  value: string | number;
}

export interface EffectGroup {
  axis: DimensionKey;
  name: string;
  rows: EffectRow[];
}

export interface SettingEffects {
  domain: { max: number; min: number };
  groups: EffectGroup[];
  higherIsBetter: boolean;
  metric: EffectMetric;
  note: string;
}

function metricOf(entry: RankingEntry, metric: EffectMetric): number | null {
  if (metric === "rubric") {
    return entry.rubricMean;
  }
  if (metric === "counted") {
    return entry.countedRate;
  }
  return entry.firstWordMedianMs === null
    ? null
    : entry.firstWordMedianMs / 1000;
}

/**
 * For each setting that varies in the sweep, the setups that share a value
 * and their average on one measure. A setup with no report, or no value for the
 * measure, is left out.
 */
export function settingEffects(
  summary: SweepSummary,
  reports: ReadonlyMap<string, ParseOutcome<SetupReport>>,
  metric: EffectMetric
): SettingEffects {
  const info = effectMetrics.find((candidate) => candidate.id === metric);
  const measured: {
    entry: RankingEntry;
    setup: SetupDimensions;
    value: number;
  }[] = [];
  for (const entry of summary.ranking) {
    const report = reportOf(reports, entry.setupId);
    const value = metricOf(entry, metric);
    if (report !== undefined && value !== null) {
      measured.push({ entry, setup: report.setup, value });
    }
  }
  const colorAxis = colorAxisOf(summary.axes);
  const groups: EffectGroup[] = [];
  for (const key of dimensionKeys) {
    const values = summary.axes[key] ?? [];
    if (values.length < 2) {
      continue;
    }
    const rows: EffectRow[] = [];
    values.forEach((value, position) => {
      const dots = measured
        .filter((item) => String(item.setup[key]) === String(value))
        .map((item) => ({ setupId: item.entry.setupId, value: item.value }));
      if (dots.length === 0) {
        return;
      }
      rows.push({
        colorIndex: key === colorAxis ? position % seriesColorCount : undefined,
        dots,
        label: dimensionValueLabel(key, value),
        mean: dots.reduce((sum, dot) => sum + dot.value, 0) / dots.length,
        value,
      });
    });
    if (rows.length > 1) {
      groups.push({ axis: key, name: dimensionLabel[key], rows });
    }
  }
  const all = groups.flatMap((group) =>
    group.rows.flatMap((row) => row.dots.map((dot) => dot.value))
  );
  const high = all.length === 0 ? 1 : Math.max(...all);
  const low = all.length === 0 ? 0 : Math.min(...all);
  const pad = Math.max((high - low) * 0.08, 0.01);
  const zeroBased = metric !== "rubric";
  return {
    domain: {
      max: high + pad,
      min: zeroBased ? 0 : Math.max(0, low - pad),
    },
    groups,
    higherIsBetter: info?.higherIsBetter ?? true,
    metric,
    note: info?.note ?? "",
  };
}

// --- where the top setups fail -----------------------------------------------

/** The heat ramp from 0 to 6: none, to 5%, 10%, 20%, 35%, 60%, and more. */
export function heatLevel(rate: number): 0 | 1 | 2 | 3 | 4 | 5 | 6 {
  if (rate <= 0) {
    return 0;
  }
  if (rate <= 0.05) {
    return 1;
  }
  if (rate <= 0.1) {
    return 2;
  }
  if (rate <= 0.2) {
    return 3;
  }
  if (rate <= 0.35) {
    return 4;
  }
  return rate <= 0.6 ? 5 : 6;
}

export interface HeatCell {
  failures: number;
  graded: number;
  level: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  /** The share of graded items that failed. Null when the check did not apply to the setup. */
  rate: number | null;
}

export interface HeatRow {
  cells: HeatCell[];
  label: string;
  rank: number;
  setupId: string;
}

export interface HeatMap {
  columns: { id: string; label: string }[];
  rows: HeatRow[];
}

/**
 * The first setups of the ranking against the counted checks that applied to at
 * least one of them. The columns with the most failures come first.
 */
export function heatMap(
  summary: SweepSummary,
  reports: ReadonlyMap<string, ParseOutcome<SetupReport>>,
  rowCount = 12
): HeatMap {
  const keys = varyingDimensions(summary.axes);
  const picked = summary.ranking.slice(0, rowCount).map((entry, index) => {
    const report = reportOf(reports, entry.setupId);
    return { entry, index, report };
  });
  const totals = new Map<string, number>();
  for (const { report } of picked) {
    for (const check of report?.summary.countedByCheck ?? []) {
      if (checkTier(check.id) === "counted" && check.graded > 0) {
        totals.set(check.id, (totals.get(check.id) ?? 0) + check.rate);
      }
    }
  }
  const columns = [...totals.entries()]
    .sort(
      (a, b) => b[1] - a[1] || checkLabel(a[0]).localeCompare(checkLabel(b[0]))
    )
    .map(([id]) => ({ id, label: checkLabel(id) }));
  const rows = picked.map(({ entry, index, report }) => ({
    cells: columns.map((column): HeatCell => {
      const check = report?.summary.countedByCheck.find(
        (candidate) => candidate.id === column.id
      );
      if (check === undefined || check.graded === 0) {
        return { failures: 0, graded: 0, level: 0, rate: null };
      }
      return {
        failures: check.failures,
        graded: check.graded,
        level: heatLevel(check.rate),
        rate: check.rate,
      };
    }),
    label:
      report === undefined ? entry.setupId : setupLabel(report.setup, keys),
    rank: index + 1,
    setupId: entry.setupId,
  }));
  return { columns, rows };
}

// --- why the best setup is first ---------------------------------------------

const rubricTieMargin = 0.05;
const rateSlack = 1e-9;

/** Names the other setup for a sentence: what differs when one setting does, else its label. */
function namedAgainst(first: RankingRow, other: RankingRow): string {
  if (first.setup !== undefined && other.setup !== undefined) {
    const differing = dimensionKeys.filter(
      (key) => first.setup?.[key] !== other.setup?.[key]
    );
    const only = differing.length === 1 ? differing[0] : undefined;
    if (only !== undefined) {
      const phrase = settingPhrase(only, other.setup[only]);
      const kept =
        only === "thinking" || only === "memory" || only === "contextLength";
      return `the same setup with ${kept ? phrase : `${phrase.charAt(0).toLowerCase()}${phrase.slice(1)}`}`;
    }
  }
  return other.label;
}

/**
 * One sentence on why the first setup beats the second. It names the first rule
 * of the ranking that tells them apart: every reply graded, the hard checks,
 * counted failures, rubric mean (a gap over 0.05), steadiness, then the wait.
 */
export function whyFirst(first: RankingRow, second: RankingRow): string {
  const a = first.entry;
  const b = second.entry;
  const rival = `#${second.rank}, ${namedAgainst(first, second)}`;
  if (a.incomplete !== b.incomplete) {
    return a.incomplete
      ? `Ranks above ${rival}.`
      : `Beats ${rival}, because every reply of this setup was graded and some of #${second.rank}'s were not.`;
  }
  if (a.passedHard !== b.passedHard) {
    const failed = b.hardFailed.map((id) => checkLabel(id)).join(", ");
    return a.passedHard
      ? `Beats ${rival}, on hard checks: it passes all four, and #${second.rank} fails ${failed}.`
      : `Ranks above ${rival}.`;
  }
  if (Math.abs(a.countedRate - b.countedRate) > rateSlack) {
    return `Beats ${rival}, on counted failures: ${formatRate(a.countedRate)} to ${formatRate(b.countedRate)}.`;
  }
  if (a.rubricMean !== null && b.rubricMean === null) {
    return `Beats ${rival}, on rubric mean: ${formatScore(a.rubricMean)}, and #${second.rank} has none. Counted failures are the same, ${formatRate(a.countedRate)}.`;
  }
  if (
    a.rubricMean !== null &&
    b.rubricMean !== null &&
    a.rubricMean - b.rubricMean > rubricTieMargin + rateSlack
  ) {
    return `Beats ${rival}, on rubric mean: ${formatScore(a.rubricMean)} to ${formatScore(b.rubricMean)}. Counted failures are the same, ${formatRate(a.countedRate)}.`;
  }
  const spreadA = a.spread ?? 0;
  const spreadB = b.spread ?? 0;
  if (Math.abs(spreadA - spreadB) > rateSlack) {
    return `Ties ${rival}, on counted failures and rubric mean, and has the steadier scores: spread ±${spreadA.toFixed(2)} to ±${spreadB.toFixed(2)}.`;
  }
  if (a.firstWordMedianMs !== b.firstWordMedianMs) {
    return `Ties ${rival}, on counted failures, rubric mean, and spread, and replies sooner: ${formatMs(a.firstWordMedianMs)} to ${formatMs(b.firstWordMedianMs)}.`;
  }
  return `Ties ${rival}, on every measure. The setup id breaks the tie.`;
}
