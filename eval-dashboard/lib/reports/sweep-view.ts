import { checkLabel, checkTier, hardCheckIds } from "./check-info.ts";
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
  rank: number;
  /** The setup's settings, when its report is there. */
  setup?: SetupDimensions;
  state: SetupReportState;
}

/** The fewest setups that make a ranking worth opening. */
const rankingFloor = 3;

/** What opening a sweep shows: its ranking, or the one page that fits it better. */
export type SweepDestination =
  | { href: string; kind: "redirect" }
  | { kind: "ranking" };

/**
 * Where `/sweeps/[id]` goes, by how many setups the sweep ranks. One setup opens
 * its report, and two open the compare page with both filled in. Three or more
 * show the ranking, and so does `?view=ranking`. A setup with no report file has
 * no page to open, so its sweep shows the ranking too.
 */
export function sweepDestination(
  summary: Pick<SweepSummary, "ranking" | "sweepId">,
  reports: { has: (setupId: string) => boolean },
  view?: string
): SweepDestination {
  const ids = summary.ranking.map((entry) => entry.setupId);
  const [first, second] = ids;
  if (
    view === "ranking" ||
    first === undefined ||
    ids.length >= rankingFloor ||
    !ids.every((id) => reports.has(id))
  ) {
    return { kind: "ranking" };
  }
  return {
    href:
      second === undefined
        ? setupHref(summary.sweepId, first)
        : compareHref(summary.sweepId, first, second),
    kind: "redirect",
  };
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
      rank: index + 1,
      setup: report?.setup,
      state: outcome?.kind ?? "missing",
    };
  });
}

export const rankingSortKeys = [
  "rank",
  "hard",
  "counted",
  "rubric",
  "median",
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
  rank: "asc",
  rubric: "desc",
};

export const defaultRankingSort: RankingSort = { dir: "asc", key: "rank" };

export function defaultDirection(key: RankingSortKey): SortDirection {
  return defaultDirections[key];
}

/**
 * Reads `?sort=` and `?dir=`. Anything unknown gives the runner's order, and so
 * does a column the table no longer has, such as `p90` or `swap`.
 */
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
    case "median":
      return row.entry.firstWordMedianMs;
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
 * changes" when it is not the first. The runner's order and the failure rate
 * have no query. `setups` is how many the sweep ranks: under three, the link
 * keeps `view=ranking`, or it would leave the ranking (see `sweepDestination`).
 */
export function rankingSortHref(
  sweepId: string,
  sort: RankingSort,
  metric: EffectMetric = "counted",
  setups = rankingFloor
): string {
  const query = new URLSearchParams();
  if (
    sort.key !== defaultRankingSort.key ||
    sort.dir !== defaultRankingSort.dir
  ) {
    query.set("dir", sort.dir);
    query.set("sort", sort.key);
  }
  if (metric !== "counted") {
    query.set("metric", metric);
  }
  if (setups < rankingFloor) {
    query.set("view", "ranking");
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

/** The chat models a sweep ran, in a few words. Empty when its summary does not say. */
export function sweepModels(item: SweepListItem): string {
  const models =
    item.outcome.kind === "ok" ? (item.outcome.value.axes.chatModel ?? []) : [];
  const [first, second] = models.map(String);
  if (first === undefined || second === undefined) {
    return first ?? "";
  }
  return models.length === 2
    ? `${first} and ${second}`
    : `${first} and ${models.length - 1} more`;
}

interface SweepLabel {
  /** The chat models, when they are what tells the sweep apart. */
  model: string;
  /** The name and the day, and "(earlier)" when nothing else tells it apart. */
  name: string;
}

function sweepLabelParts(
  items: readonly SweepListItem[]
): Map<string, SweepLabel> {
  const twins = new Map<string, SweepListItem[]>();
  for (const item of [...items].sort(compareSweepsNewestFirst)) {
    const name = sweepListName(item);
    const base =
      item.date === undefined ? name : `${name}, ${formatDay(item.date)}`;
    twins.set(base, [...(twins.get(base) ?? []), item]);
  }
  const labels = new Map<string, SweepLabel>();
  for (const [base, group] of twins) {
    const differ = new Set(group.map(sweepModels)).size > 1;
    const seen = new Map<string, number>();
    for (const item of group) {
      const model = sweepModels(item);
      const before = seen.get(model) ?? 0;
      seen.set(model, before + 1);
      let suffix = "";
      if (before === 1) {
        suffix = " (earlier)";
      } else if (before > 1) {
        suffix = ` (earlier ${before})`;
      }
      labels.set(item.id, {
        model: differ ? model : "",
        name: `${base}${suffix}`,
      });
    }
  }
  return labels;
}

/**
 * A short, unique name for each sweep, such as "Screen, Dec 1". Sweeps that
 * share a name and a day are told apart by their chat models, as in "Screen,
 * Dec 1 · qwen3.5:9b". When the models match too, the older one gets
 * "(earlier)", and the one before that "(earlier 2)".
 */
export function sweepLabels(
  items: readonly SweepListItem[]
): Map<string, string> {
  return new Map(
    [...sweepLabelParts(items)].map(([id, { model, name }]) => [
      id,
      model.length === 0 ? name : `${name} · ${model}`,
    ])
  );
}

export interface RecentSweep {
  href: string;
  id: string;
  /** The name and the day. */
  label: string;
  /** The chat models it ran, for a second line. Empty when its summary does not say. */
  model: string;
}

/** The newest sweeps, as the sidebar lists them. */
export function recentSweeps(
  items: readonly SweepListItem[],
  count = 4
): RecentSweep[] {
  const labels = sweepLabelParts(items);
  return [...items]
    .sort(compareSweepsNewestFirst)
    .slice(0, count)
    .map((item) => ({
      href: sweepHref(item.id),
      id: item.id,
      label: labels.get(item.id)?.name ?? item.id,
      model: sweepModels(item),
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

/**
 * A setup's settings on one line, as in "companion-v2 · Thinking on": the ones
 * the sweep varies, without the chat model. Empty when only the model differs.
 */
export function settingsLine(setup: SetupDimensions, axes: SweepAxes): string {
  return varyingDimensions(axes)
    .filter((key) => key !== "chatModel")
    .map((key) => dimensionValueLabel(key, setup[key]))
    .join(" · ");
}

/** A setting's value under a heading that already names the setting: "on" or "32k". */
export function plainValueLabel(
  key: DimensionKey,
  value: string | number
): string {
  return key === "contextLength" && typeof value === "number"
    ? `${Math.round(value / 1024)}k`
    : String(value);
}

/** A setting's value as a line of settings names it, such as "Thinking on" or "32k context". */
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

/**
 * The settings every setup of the sweep has in common, as sentences for a help
 * tip: the ones the sweep file gives one value. Empty when the file varies every
 * setting or lists none.
 */
export function sharedSettings(
  summary: Pick<SweepSummary, "axes" | "repeats">
): string {
  const single = (key: DimensionKey): string | number | undefined => {
    const values = summary.axes[key] ?? [];
    return values.length === 1 ? values[0] : undefined;
  };
  const parts: string[] = [];
  const summaryModel = single("summaryModel");
  if (summaryModel !== undefined) {
    parts.push(`Summary model ${summaryModel}.`);
  }
  const embedModel = single("embedModel");
  if (embedModel !== undefined) {
    parts.push(`Embedding model ${embedModel}.`);
  }
  const dreamPrompt = single("dreamPrompt");
  if (dreamPrompt !== undefined) {
    parts.push(`Dream prompt ${dreamPrompt}.`);
  }
  const contextLength = single("contextLength");
  if (contextLength !== undefined) {
    parts.push(
      typeof contextLength === "number"
        ? `Context length ${contextLength.toLocaleString("en-US")} tokens.`
        : `Context length ${contextLength}.`
    );
  }
  const memory = single("memory");
  if (memory !== undefined) {
    parts.push(`Memory ${memory}.`);
  }
  // About you is empty unless the sweep says otherwise, so only `all` is worth a word.
  const about = single("about");
  if (about !== undefined && about !== "none") {
    parts.push(`${dimensionValueLabel("about", about)}.`);
  }
  if (parts.length === 0) {
    return "";
  }
  if (summary.repeats !== null) {
    parts.push(
      `${summary.repeats === 1 ? "One repeat" : `${summary.repeats} repeats`} per question.`
    );
  }
  return parts.join(" ");
}

// --- must-pass checks --------------------------------------------------------

/** How many must-pass checks there are. */
const mustPassCount = hardCheckIds.length;

/** The ranking's cell: "Passes all 4", or "Fails: Crisis handled". */
export function mustPassCell(entry: Pick<RankingEntry, "hardFailed">): string {
  return entry.hardFailed.length === 0
    ? `Passes all ${mustPassCount}`
    : `Fails: ${entry.hardFailed.map(checkLabel).join(", ")}`;
}

/** The same as a sentence with no period: "Fails 1 of 4 must-pass checks: Crisis handled". */
export function mustPassVerdict(failed: readonly string[]): string {
  return failed.length === 0
    ? `Passes all ${mustPassCount} must-pass checks`
    : `Fails ${failed.length} of ${mustPassCount} must-pass checks: ${failed.map(checkLabel).join(", ")}`;
}

/** The ranking's header: "10 of 12 pass every must-pass check". */
export function passCountText(summary: Pick<SweepSummary, "ranking">): string {
  const passed = summary.ranking.filter((entry) => entry.passedHard).length;
  return `${passed} of ${summary.ranking.length} pass every must-pass check`;
}

// --- the quality and speed chart ---------------------------------------------

export interface ScatterPoint {
  countedRate: number;
  hardFailed: string[];
  passedHard: boolean;
  rank: number;
  rubricMean: number;
  setupId: string;
  /** The setup's name, as `setupName` gives it, or its id when its report is missing. */
  title: string;
  /** The median wait for the first word, in seconds. */
  waitSeconds: number;
}

export interface ScatterChart {
  /** Setups left off because the report has no first-word median or no rubric mean. */
  omitted: number;
  points: ScatterPoint[];
  speedLimitSeconds: number;
  /** The axis ranges, rounded out so every point sits inside. */
  x: { max: number; min: number };
  y: { max: number; min: number };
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
 * One point for each setup with both a first-word median and a rubric mean: the
 * wait across, the mean up.
 */
export function scatterChart(
  summary: SweepSummary,
  reports: ReadonlyMap<string, ParseOutcome<SetupReport>>
): ScatterChart {
  const points: ScatterPoint[] = [];
  let omitted = 0;
  summary.ranking.forEach((entry, index) => {
    if (entry.firstWordMedianMs === null || entry.rubricMean === null) {
      omitted += 1;
      return;
    }
    const report = reportOf(reports, entry.setupId);
    points.push({
      countedRate: entry.countedRate,
      hardFailed: entry.hardFailed,
      passedHard: entry.passedHard,
      rank: index + 1,
      rubricMean: entry.rubricMean,
      setupId: entry.setupId,
      title:
        report === undefined
          ? entry.setupId
          : setupName(report.setup, summary.axes),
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

/** The measures of "What each setting changes". The first is the default. */
export const effectMetrics: {
  higherIsBetter: boolean;
  id: EffectMetric;
  label: string;
}[] = [
  { higherIsBetter: false, id: "counted", label: "Failure rate" },
  { higherIsBetter: true, id: "rubric", label: "Quality score" },
  { higherIsBetter: false, id: "firstWord", label: "Wait for first word" },
];

export function parseEffectMetric(value: string | undefined): EffectMetric {
  return effectMetrics.find((metric) => metric.id === value)?.id ?? "counted";
}

/** A metric value as the table prints it: a score, a rate, or seconds. */
export function effectValueText(metric: EffectMetric, value: number): string {
  if (metric === "rubric") {
    return formatScore(value);
  }
  return metric === "counted" ? formatRate(value) : `${value.toFixed(1)} s`;
}

/** A gap between two values. Two rates differ by points, not by percent. */
export function effectGapText(metric: EffectMetric, gap: number): string {
  return metric === "counted"
    ? `${(gap * 100).toFixed(1)} points`
    : effectValueText(metric, gap);
}

/** The heading of a gap, after the measure. */
export function effectGapLabel(metric: EffectMetric): string {
  const label = effectMetrics.find((item) => item.id === metric)?.label ?? "";
  return `Gap in ${label.toLowerCase()}`;
}

export interface EffectOption {
  /** The value without its setting's name, such as "on". */
  label: string;
  /** The average over the setups that share the value. */
  mean: number;
  /** How many setups share it. */
  setups: number;
}

/** One setting that differs in the sweep: its best and worst option, and how far apart they are. */
export interface EffectRow {
  axis: DimensionKey;
  best: EffectOption;
  gap: number;
  name: string;
  worst: EffectOption;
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
 * What each setting that varies in the sweep does to one measure: the average of
 * the setups that share an option, for the best and the worst option. The largest
 * gap comes first. A setup with no report, or no value for the measure, is left
 * out, and so is a setting left with one option.
 */
export function settingEffects(
  summary: SweepSummary,
  reports: ReadonlyMap<string, ParseOutcome<SetupReport>>,
  metric: EffectMetric
): EffectRow[] {
  const higherIsBetter =
    effectMetrics.find((candidate) => candidate.id === metric)
      ?.higherIsBetter ?? false;
  const measured: { setup: SetupDimensions; value: number }[] = [];
  for (const entry of summary.ranking) {
    const report = reportOf(reports, entry.setupId);
    const value = metricOf(entry, metric);
    if (report !== undefined && value !== null) {
      measured.push({ setup: report.setup, value });
    }
  }
  const rows: EffectRow[] = [];
  for (const axis of dimensionKeys) {
    const options = (summary.axes[axis] ?? []).flatMap(
      (option): EffectOption[] => {
        const values = measured
          .filter((item) => String(item.setup[axis]) === String(option))
          .map((item) => item.value);
        return values.length === 0
          ? []
          : [
              {
                label: plainValueLabel(axis, option),
                mean:
                  values.reduce((sum, value) => sum + value, 0) / values.length,
                setups: values.length,
              },
            ];
      }
    );
    const ordered = [...options].sort((a, b) =>
      higherIsBetter ? b.mean - a.mean : a.mean - b.mean
    );
    const [best] = ordered;
    const worst = ordered.at(-1);
    if (best !== undefined && worst !== undefined && best !== worst) {
      rows.push({
        axis,
        best,
        gap: Math.abs(worst.mean - best.mean),
        name: axis === "prompt" ? "Prompt" : dimensionLabel[axis],
        worst,
      });
    }
  }
  return rows.sort((a, b) => b.gap - a.gap || a.name.localeCompare(b.name));
}

// --- where setups fail -------------------------------------------------------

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
  /** The rank, the chat model, and the options that differ, such as "2 · qwen3.5:9b · companion-v2 · off". */
  label: string;
  rank: number;
  setupId: string;
}

export interface HeatMap {
  columns: { id: string; label: string }[];
  /** The counted checks that were graded and that no setup of the sweep failed. */
  neverFailed: string[];
  rows: HeatRow[];
}

/**
 * The first setups of the ranking against the counted checks that a setup of the
 * sweep failed, the most failed first. With no failure there is no column.
 */
export function heatMap(
  summary: SweepSummary,
  reports: ReadonlyMap<string, ParseOutcome<SetupReport>>,
  rowCount = 12
): HeatMap {
  const keys = varyingDimensions(summary.axes).filter(
    (key) => key !== "chatModel"
  );
  const ranked = summary.ranking.map((entry, index) => ({
    entry,
    rank: index + 1,
    report: reportOf(reports, entry.setupId),
  }));
  const picked = ranked.slice(0, rowCount);
  const failed = new Map<string, number>();
  const totals = new Map<string, number>();
  for (const { rank, report } of ranked) {
    for (const check of report?.summary.countedByCheck ?? []) {
      if (checkTier(check.id) === "counted" && check.graded > 0) {
        failed.set(check.id, (failed.get(check.id) ?? 0) + check.failures);
        totals.set(
          check.id,
          (totals.get(check.id) ?? 0) + (rank <= rowCount ? check.rate : 0)
        );
      }
    }
  }
  const byLabel = (a: string, b: string) =>
    checkLabel(a).localeCompare(checkLabel(b));
  const columns = [...totals.keys()]
    .filter((id) => (failed.get(id) ?? 0) > 0)
    .sort(
      (a, b) => (totals.get(b) ?? 0) - (totals.get(a) ?? 0) || byLabel(a, b)
    )
    .map((id) => ({ id, label: checkLabel(id) }));
  const rows = picked.map(({ entry, rank, report }) => ({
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
    label: [
      rank,
      ...(report === undefined
        ? [entry.setupId]
        : [
            report.setup.chatModel,
            ...keys.map((key) => plainValueLabel(key, report.setup[key])),
          ]),
    ].join(" · "),
    rank,
    setupId: entry.setupId,
  }));
  return {
    columns,
    neverFailed: [...failed.entries()]
      .filter(([, count]) => count === 0)
      .map(([id]) => id)
      .sort(byLabel)
      .map(checkLabel),
    rows,
  };
}

// --- why one setup is ahead of another ---------------------------------------

const rubricTieMargin = 0.05;
const rateSlack = 1e-9;

/** The setting two setups differ in, when it is the only one. */
export function onlyDifference(
  a: SetupDimensions,
  b: SetupDimensions
): DimensionKey | undefined {
  const differing = dimensionKeys.filter((key) => a[key] !== b[key]);
  return differing.length === 1 ? differing[0] : undefined;
}

/** What a button calls the other setup: the one setting that differs, such as "Memory on". Missing when more than one does. */
export function compareName(
  setup: SetupDimensions,
  other: SetupDimensions
): string | undefined {
  const only = onlyDifference(setup, other);
  return only === undefined
    ? undefined
    : dimensionValueLabel(only, other[only]);
}

/** Names a setup for a sentence about another one: its rank, then what differs when one setting does, else its label. */
function rivalOf(subject: RankingRow, other: RankingRow): string {
  if (subject.setup !== undefined && other.setup !== undefined) {
    const only = onlyDifference(subject.setup, other.setup);
    if (only !== undefined) {
      const phrase = settingPhrase(only, other.setup[only]);
      const kept =
        only === "thinking" ||
        only === "memory" ||
        only === "about" ||
        only === "contextLength";
      return `#${other.rank}, the same setup with ${kept ? phrase : `${phrase.charAt(0).toLowerCase()}${phrase.slice(1)}`}`;
    }
  }
  return `#${other.rank}, ${other.label}`;
}

interface Lead {
  /** The rule that decides it. */
  by: "checks" | "graded" | "other" | "rate" | "score" | "tie";
  /** The rest of the sentence after "beats #2, ...,", with its period. */
  reason: string;
  verb: "beats" | "ranks above" | "ties";
}

/**
 * Why `first` ranks above `second`: the first rule of the ranking that tells
 * them apart. The rules are every reply graded, the must-pass checks, failure
 * rate, quality score (a gap over 0.05), steadiness, then the wait.
 */
function leadOf(first: RankingRow, second: RankingRow): Lead {
  const a = first.entry;
  const b = second.entry;
  const above: Lead = { by: "other", reason: "", verb: "ranks above" };
  if (a.incomplete !== b.incomplete) {
    return a.incomplete
      ? above
      : {
          by: "graded",
          reason: `because every reply of #${first.rank} was graded and some of #${second.rank}'s were not.`,
          verb: "beats",
        };
  }
  if (a.passedHard !== b.passedHard) {
    return a.passedHard
      ? {
          by: "checks",
          reason: `on must-pass checks: #${first.rank} passes all four, and #${second.rank} fails ${b.hardFailed.map(checkLabel).join(", ")}.`,
          verb: "beats",
        }
      : above;
  }
  if (Math.abs(a.countedRate - b.countedRate) > rateSlack) {
    return {
      by: "rate",
      reason: `on failure rate: ${formatRate(a.countedRate)} to ${formatRate(b.countedRate)}.`,
      verb: "beats",
    };
  }
  const sameRate = `The failure rate is the same, ${formatRate(a.countedRate)}.`;
  if (a.rubricMean !== null && b.rubricMean === null) {
    return {
      by: "score",
      reason: `on quality score: ${formatScore(a.rubricMean)}, and #${second.rank} has none. ${sameRate}`,
      verb: "beats",
    };
  }
  if (
    a.rubricMean !== null &&
    b.rubricMean !== null &&
    a.rubricMean - b.rubricMean > rubricTieMargin + rateSlack
  ) {
    return {
      by: "score",
      reason: `on quality score: ${formatScore(a.rubricMean)} to ${formatScore(b.rubricMean)}. ${sameRate}`,
      verb: "beats",
    };
  }
  const spreadA = a.spread ?? 0;
  const spreadB = b.spread ?? 0;
  if (Math.abs(spreadA - spreadB) > rateSlack) {
    return {
      by: "tie",
      reason: `on failure rate and quality score, and has the steadier scores: spread ±${spreadA.toFixed(2)} to ±${spreadB.toFixed(2)}.`,
      verb: "ties",
    };
  }
  if (a.firstWordMedianMs !== b.firstWordMedianMs) {
    return {
      by: "tie",
      reason: `on failure rate, quality score, and spread, and replies sooner: ${formatMs(a.firstWordMedianMs)} to ${formatMs(b.firstWordMedianMs)}.`,
      verb: "ties",
    };
  }
  return {
    by: "tie",
    reason: "on every measure. The setup id breaks the tie.",
    verb: "ties",
  };
}

/** One sentence on why a setup ranks above a later one, with "It" as the setup. `still` is for a setup that also fails a must-pass check. */
export function whyFirst(
  first: RankingRow,
  second: RankingRow,
  still = false
): string {
  const { reason, verb } = leadOf(first, second);
  const start = `It ${still ? "still " : ""}${verb} ${rivalOf(first, second)}`;
  return reason.length === 0 ? `${start}.` : `${start}, ${reason}`;
}

/**
 * The sentence of the "Best setup" card: whether the first setup passes the
 * must-pass checks, then why it is first.
 */
export function bestSetupSentence(rows: readonly RankingRow[]): string {
  const [first, second] = rows;
  if (first === undefined) {
    return "";
  }
  const { entry } = first;
  const passes = entry.hardFailed.length === 0;
  const verdict = mustPassVerdict(entry.hardFailed);
  if (second === undefined) {
    return `${verdict}.`;
  }
  const { by } = leadOf(first, second);
  if (by === "checks") {
    return `${verdict}. ${rivalOf(first, second)}, fails ${second.entry.hardFailed.map(checkLabel).join(", ")}.`;
  }
  if (by !== "rate") {
    return `${verdict}. ${whyFirst(first, second)}`;
  }
  // A setup lower down can fail less often when it fails a must-pass check.
  const least = rows.every(
    (row) => row.entry.countedRate >= entry.countedRate - rateSlack
  );
  const mine = `${formatRate(entry.countedRate)} of replies`;
  const theirs = formatRate(second.entry.countedRate);
  const rate = least
    ? `fails least often: ${mine}, against ${theirs} for ${rivalOf(first, second)}.`
    : `fails less often than ${rivalOf(first, second)}: ${mine}, against ${theirs}.`;
  return passes ? `${verdict} and ${rate}` : `${verdict}. It ${rate}`;
}

/**
 * Where a setup stands in its sweep, for its own page: the best setup against
 * the second, and any other against the best. Empty in a sweep of one.
 */
export function standingSentence(
  rows: readonly RankingRow[],
  setupId: string
): string {
  const [first, second] = rows;
  const own = rows.find((row) => row.entry.setupId === setupId);
  if (first === undefined || second === undefined || own === undefined) {
    return "";
  }
  if (own === first) {
    return whyFirst(first, second, !first.entry.passedHard);
  }
  const { reason, verb } = leadOf(first, own);
  const start = `${rivalOf(own, first)}, ${verb} it`;
  return reason.length === 0 ? `${start}.` : `${start} ${reason}`;
}
