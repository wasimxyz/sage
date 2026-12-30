import { checkLabel, checkTier } from "./check-info.ts";
import { type ListedSweep, mustPassState } from "./must-pass.ts";
import type { SetupReport, SweepData, SweepSummary } from "./sweep-types.ts";
import { type HeatCell, heatCellOf, sweepListName } from "./sweep-view.ts";

// What the overview needs: the numbers for a sweep's row, the pages of the
// table, and where each model passes and fails. Nothing here reads a file.

// --- one sweep's headline numbers --------------------------------------------

export interface SweepHeadline {
  /** The best setup's failures per item. The best setup is the first in the ranking. */
  bestCounted: number | null;
  /** The best setup's quality score. */
  bestRubric: number | null;
  /** Setups that passed every hard check. */
  passedHard: number;
  setups: number;
}

/** The numbers a sweep's row shows, from its ranking. */
export function sweepHeadline(
  summary: Pick<SweepSummary, "ranking">
): SweepHeadline {
  const best = summary.ranking.at(0);
  return {
    bestCounted: best?.countedRate ?? null,
    bestRubric: best?.rubricMean ?? null,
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

// --- where each model passes and fails ---------------------------------------

export interface ModelRow {
  cells: HeatCell[];
  /** When the model's sweep ran, as an ISO date. */
  date?: string;
  model: string;
  /** Which of `neverFailed` this model was not graded on. */
  notGraded: string[];
  setupId: string;
  sweepId: string;
}

export interface ModelFailures {
  /** The counted checks that a model failed. */
  columns: { id: string; label: string }[];
  /** The counted checks that were graded and that no model failed, by name. */
  neverFailed: string[];
  rows: ModelRow[];
}

/**
 * The Default sweeps that hold each chat model's latest results, newest first.
 * Only Default sweeps count: they all run the same tests, so their failure
 * rates compare. A sweep whose models all have a newer one is left out.
 */
export function latestDefaultSweeps(
  sweeps: readonly ListedSweep[]
): ListedSweep[] {
  const seen = new Set<string>();
  return sweeps.filter((item) => {
    if (item.outcome.kind !== "ok" || sweepListName(item) !== "Default") {
      return false;
    }
    const models = (item.outcome.value.axes.chatModel ?? []).map(String);
    const isNew = models.some((model) => !seen.has(model));
    for (const model of models) {
      seen.add(model);
    }
    return isNew;
  });
}

/**
 * The step for a share, from the whole percent the cell shows, so two cells
 * with the same number have the same colour: none, to 10%, to 20%, under 30%,
 * and 30% or more.
 */
export function modelHeatLevel(rate: number): 0 | 1 | 2 | 3 | 4 {
  if (rate <= 0) {
    return 0;
  }
  const percent = Math.round(rate * 100);
  if (percent <= 10) {
    return 1;
  }
  if (percent <= 20) {
    return 2;
  }
  return percent < 30 ? 3 : 4;
}

/**
 * Each chat model's best setup in the first sweep that has one, against the
 * counted checks. A check that one of them failed has a column, and the rest are
 * named together. The model with the fewest failures per item and the check with
 * the most failures come first.
 */
export function modelFailures(sweeps: readonly SweepData[]): ModelFailures {
  const best = new Map<string, { report: SetupReport; sweep: SweepData }>();
  for (const sweep of sweeps) {
    const ranking =
      sweep.summary.kind === "ok" ? sweep.summary.value.ranking : [];
    for (const { setupId } of ranking) {
      const outcome = sweep.reports.get(setupId);
      if (outcome?.kind === "ok") {
        const report = outcome.value;
        const model = report.setup.chatModel;
        if (!best.has(model)) {
          best.set(model, { report, sweep });
        }
      }
    }
  }
  const picked = [...best.entries()].sort(
    ([, a], [, b]) =>
      a.report.summary.countedRate - b.report.summary.countedRate
  );
  const totals = new Map<string, number>();
  for (const [, { report }] of picked) {
    for (const check of report.summary.countedByCheck) {
      if (checkTier(check.id) === "counted" && check.graded > 0) {
        totals.set(check.id, (totals.get(check.id) ?? 0) + check.rate);
      }
    }
  }
  const columns = [...totals.entries()]
    .filter(([, total]) => total > 0)
    .sort(
      ([a, rateA], [b, rateB]) =>
        rateB - rateA || checkLabel(a).localeCompare(checkLabel(b))
    )
    .map(([id]) => ({ id, label: checkLabel(id) }));
  const others = [...totals.entries()]
    .filter(([, total]) => total === 0)
    .map(([id]) => ({ id, label: checkLabel(id) }))
    .sort((a, b) => a.label.localeCompare(b.label));
  return {
    columns,
    neverFailed: others.map((check) => check.label),
    rows: picked.map(([model, { report, sweep }]) => ({
      cells: columns.map((column) =>
        heatCellOf(report, column.id, modelHeatLevel)
      ),
      date: sweep.date,
      model,
      notGraded: others
        .filter((check) => heatCellOf(report, check.id).rate === null)
        .map((check) => check.label),
      setupId: report.setupId,
      sweepId: sweep.id,
    })),
  };
}
