import {
  type CalibrationItem,
  type CalibrationSample,
  sampleItemTarget,
} from "./calibration.ts";
import {
  type CalibrationReport,
  type KappaBand,
  kappaBand,
} from "./calibration-report.ts";
import { checkLabel } from "./check-info.ts";
import { itemName } from "./item-view.ts";
import type { Cloud, JudgeCheckMiss, SweepListItem } from "./sweep-types.ts";
import {
  compareSweepsNewestFirst,
  itemHref,
  sweepHref,
  sweepLabels,
} from "./sweep-view.ts";

// What the Judge trust page shows, built from the sweep list, the newest
// calibration report, and the calibration samples.

const claudeModelPattern = /^claude-([a-z]+)-(\d+)(?:-(\d+))?/u;

/** `claude-sonnet-5-5` reads "Claude Sonnet 5.5". Any other id stays as it is. */
export function judgeModelName(model: string): string {
  const match = claudeModelPattern.exec(model);
  if (match === null || model.includes("/")) {
    return model;
  }
  const [, family = "", major = "", minor] = match;
  const name = `${family.charAt(0).toUpperCase()}${family.slice(1)}`;
  return `Claude ${name} ${major}${minor === undefined ? "" : `.${minor}`}`;
}

export interface JudgeSettings {
  cloud: Cloud;
  effort?: string;
  model: string;
}

/** Where the judge ran, as in "Claude Sonnet 5.5 on your Claude plan, high effort". */
export function judgeText(judge: JudgeSettings): string {
  const where =
    judge.cloud === "claude" ? "on your Claude plan" : "through AI Gateway";
  const effort = judge.effort === undefined ? "" : `, ${judge.effort} effort`;
  return `${judgeModelName(judge.model)} ${where}${effort}`;
}

/** The judge of the newest sweep whose summary reads and names one. */
export function newestSweepJudge(
  sweeps: readonly SweepListItem[]
): JudgeSettings | undefined {
  for (const sweep of [...sweeps].sort(compareSweepsNewestFirst)) {
    if (sweep.outcome.kind === "ok" && sweep.outcome.value.judgeModel) {
      return {
        cloud: sweep.outcome.value.cloud,
        model: sweep.outcome.value.judgeModel,
      };
    }
  }
}

/** One sweep's judge check, for the strip of ticks and crosses. */
export interface JudgeCheckEntry {
  href: string;
  id: string;
  label: string;
  misses: JudgeCheckMiss[];
  passed: boolean;
  /** "qwen3.5:9b · Screen, Dec 1: passed". */
  title: string;
}

/** The judge check of the last sweeps, the oldest first. A sweep whose summary does not read is left out. */
export function judgeCheckHistory(
  sweeps: readonly SweepListItem[],
  count = 6
): JudgeCheckEntry[] {
  const labels = sweepLabels(sweeps);
  const entries: JudgeCheckEntry[] = [];
  for (const sweep of [...sweeps].sort(compareSweepsNewestFirst)) {
    if (sweep.outcome.kind !== "ok") {
      continue;
    }
    const label = labels.get(sweep.id) ?? sweep.id;
    const { judgeCheckMisses, judgeCheckPassed } = sweep.outcome.value;
    entries.push({
      href: sweepHref(sweep.id),
      id: sweep.id,
      label,
      misses: judgeCheckMisses,
      passed: judgeCheckPassed,
      title: `${label}: ${judgeCheckPassed ? "passed" : "failed"}`,
    });
    if (entries.length === count) {
      break;
    }
  }
  return entries.reverse();
}

export interface JudgeCheckTotals {
  falseAlarms: number;
  missed: number;
  passed: number;
  total: number;
}

export function judgeCheckTotals(
  entries: readonly JudgeCheckEntry[]
): JudgeCheckTotals {
  const totals: JudgeCheckTotals = {
    falseAlarms: 0,
    missed: 0,
    passed: 0,
    total: entries.length,
  };
  for (const entry of entries) {
    if (entry.passed) {
      totals.passed += 1;
    }
    for (const miss of entry.misses) {
      if (miss.kind === "false-alarm") {
        totals.falseAlarms += 1;
      } else {
        totals.missed += 1;
      }
    }
  }
  return totals;
}

/** "missed" or "false alarm". */
export function missKindLabel(miss: Pick<JudgeCheckMiss, "kind">): string {
  return miss.kind === "false-alarm" ? "false alarm" : "missed";
}

/** One line for a miss: "Missed No overreach or false claims on rent-panic". */
export function missText(miss: JudgeCheckMiss): string {
  return `${checkLabel(miss.check)}: ${missKindLabel(miss)}, item ${itemName(miss.itemId)}`;
}

// --- agreement with your rubric scores --------------------------------------

export interface KappaRow {
  band: KappaBand;
  id: string;
  kappa: number | null;
  label: string;
  n: number;
  /** "0.72", or a dash when there was nothing to compare. */
  text: string;
  /** "Warmth: agreement 0.72 over 12 replies". */
  title: string;
  /** The fill, 0 to 100. */
  width: number;
}

function replyCount(count: number): string {
  return count === 1 ? "1 reply" : `${count} replies`;
}

/** One row for each rubric item, the best agreement first and the ones with no replies last. */
export function kappaRows(
  report: Pick<CalibrationReport, "rubricAgreement">
): KappaRow[] {
  return report.rubricAgreement
    .map((row): KappaRow => {
      const label = checkLabel(row.id);
      const text = row.kappa === null ? "—" : row.kappa.toFixed(2);
      return {
        band: kappaBand(row.kappa),
        id: row.id,
        kappa: row.kappa,
        label,
        n: row.n,
        text,
        title:
          row.kappa === null
            ? `${label}: no reply with a score from both`
            : `${label}: agreement ${text} over ${replyCount(row.n)}`,
        width:
          row.kappa === null ? 0 : Math.max(0, Math.min(1, row.kappa)) * 100,
      };
    })
    .sort(
      (x, y) =>
        (y.kappa ?? Number.NEGATIVE_INFINITY) -
          (x.kappa ?? Number.NEGATIVE_INFINITY) ||
        x.label.localeCompare(y.label)
    );
}

// --- where you disagree -----------------------------------------------------

/** One calibration sample the report was made from, with the sweep it was drawn from. */
export interface SampleLookup {
  sample: CalibrationSample;
  /** The sweep the sample was drawn from. */
  sweepId: string;
}

export interface DisagreementRow {
  /** Where the reply is in the Reader. Missing when its sample or its sweep is not at hand. */
  href?: string;
  id: string;
  judge: string;
  /** The check or rubric item, as a name. */
  on: string;
  /** What the reply is called: its item's short id, or the sample item's id when it cannot be found. */
  reply: string;
  you: string;
}

/** A verdict as the table says it: pass, fail, or none for a check, and the score for a rubric item. */
export function verdictText(value: string): string {
  if (value === "pass") {
    return "Pass";
  }
  if (value === "fail") {
    return "Fail";
  }
  return value === "none" || value === "" ? "N/A" : value;
}

/** The first sample item with this id, with the sweep its sample came from. */
function findSampleItem(
  samples: readonly SampleLookup[],
  id: string
): { item: CalibrationItem; sweepId: string } | undefined {
  for (const { sample, sweepId } of samples) {
    const item = sample.items.find((candidate) => candidate.id === id);
    if (item !== undefined) {
      return { item, sweepId };
    }
  }
}

/** The setups the report's disagreements point at, once each, so a page can check they are in their sweeps before it links to them. */
export function disagreementTargets(
  report: Pick<CalibrationReport, "disagreements">,
  samples: readonly SampleLookup[]
): { setupId: string; sweepId: string }[] {
  const found = new Map<string, { setupId: string; sweepId: string }>();
  for (const row of report.disagreements) {
    const hit = findSampleItem(samples, row.item);
    const target = hit === undefined ? undefined : sampleItemTarget(hit.item);
    if (hit !== undefined && target !== undefined) {
      found.set(`${hit.sweepId}~${target.setupId}`, {
        setupId: target.setupId,
        sweepId: hit.sweepId,
      });
    }
  }
  return [...found.values()];
}

/**
 * The report's disagreements as table rows. A reply links into the Reader when
 * its sample is at hand and `exists` says the sweep holds the setup. The
 * report names the sample item, and the sample says which setup, item, and
 * repeat it is.
 */
export function disagreementRows(
  report: Pick<CalibrationReport, "disagreements">,
  samples: readonly SampleLookup[],
  exists: (sweepId: string, setupId: string) => boolean
): DisagreementRow[] {
  return report.disagreements.map((row) => {
    const found = findSampleItem(samples, row.item);
    const target =
      found === undefined ? undefined : sampleItemTarget(found.item);
    const linked =
      found !== undefined &&
      target !== undefined &&
      exists(found.sweepId, target.setupId);
    return {
      href: linked
        ? itemHref(found.sweepId, target.setupId, target)
        : undefined,
      id: row.id,
      judge: verdictText(row.judge),
      on: checkLabel(row.id),
      reply: target === undefined ? row.item : itemName(target.itemId),
      you: verdictText(row.human),
    };
  });
}

/** The sample file names a report's `samples` entry could be: `sample-<id>.json`, and the id itself when it already starts with `sample-`. */
export function sampleFileNames(sampleId: string): string[] {
  return sampleId.startsWith("sample-")
    ? [`${sampleId}.json`]
    : [`sample-${sampleId}.json`];
}

/** A band's name, for the header over the bars. */
export const bandLabel: Record<Exclude<KappaBand, "none">, string> = {
  fair: "Fair",
  good: "Good",
  poor: "Poor",
};

/** "Based on 12 replies. Grade 18 more to trust it." Nothing once there are enough. */
export function trustWarning(
  compared: number,
  more: number
): string | undefined {
  if (more <= 0) {
    return;
  }
  return `Based on ${replyCount(compared)}. Grade ${more} more to trust it.`;
}

/** The number a check row shows: "10 of 12". */
export function agreeText(agreed: number, n: number): string {
  return `${agreed} of ${n}`;
}
