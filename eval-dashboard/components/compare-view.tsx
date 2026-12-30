import {
  FailureChangePanel,
  RubricChangePanel,
} from "@/components/compare-charts";
import { CompareItems } from "@/components/compare-items";
import type { CompareTraining } from "@/components/compare-pair-controls";
import { ComparePicker } from "@/components/compare-picker";
import {
  DeltaTiles,
  DifferenceRow,
  OutcomePanel,
} from "@/components/compare-summary";
import { PageHeader } from "@/components/page-header";
import { Panel, PanelRow } from "@/components/panel";
import { ReportProblem } from "@/components/report-problem";
import { JudgeCheckMisses, sweepFacts } from "@/components/sweep-facts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  type CompareQuery,
  changeGroups,
  changeRange,
  checkRateDeltas,
  defaultOutcome,
  deltaTiles,
  failureChangeSentence,
  filterCompared,
  filterOptions,
  filterParams,
  missingCounts,
  outcomeCounts,
  outcomeSegments,
  pairItems,
  rubricChangeDomain,
  rubricDeltas,
  type SweepChoice,
  setupChoices,
  setupDifferences,
  sharedView,
  unchangedChecks,
} from "@/lib/reports/compare.ts";
import type {
  SetupReport,
  SweepData,
  SweepSummary,
} from "@/lib/reports/sweep-types.ts";
import { sweepDestination, sweepHref } from "@/lib/reports/sweep-view.ts";

const tip =
  "Pick any two setups, from the same sweep or different ones. A is the one you're changing from, B is the one you're changing to. Only items both setups ran are compared.";

function readableReport(
  sweep: SweepData | null,
  setupId: string | undefined
): SetupReport | undefined {
  if (sweep === null || setupId === undefined) {
    return;
  }
  const outcome = sweep.reports.get(setupId);
  return outcome?.kind === "ok" ? outcome.value : undefined;
}

function readable(
  summary: SweepData["summary"] | undefined
): SweepSummary | undefined {
  return summary?.kind === "ok" ? summary.value : undefined;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** Lines about the items the bar leaves out: ones only one setup ran, and ones the judge did not grade on a side. */
function notesOf(
  pairs: ReturnType<typeof pairItems>,
  counts: ReturnType<typeof outcomeCounts>
): string[] {
  const missing = missingCounts(pairs);
  const notGraded = counts.notCompared - missing.a - missing.b;
  const notes: string[] = [];
  if (missing.b > 0) {
    notes.push(`${plural(missing.b, "item")} only in A.`);
  }
  if (missing.a > 0) {
    notes.push(`${plural(missing.a, "item")} only in B.`);
  }
  if (notGraded > 0) {
    notes.push(
      `${plural(notGraded, "item")} with no grade on one side or both.`
    );
  }
  return notes;
}

function Comparison({
  a,
  b,
  query,
  summaries,
  sweepId,
  training,
}: {
  a: SetupReport;
  b: SetupReport;
  query: CompareQuery;
  /** Each side's sweep. A's has the limits. */
  summaries: { a: SweepSummary; b?: SweepSummary };
  sweepId: string;
  training?: CompareTraining;
}) {
  const pairs = pairItems(a, b);
  const counts = outcomeCounts(pairs);
  const tab = query.outcome ?? defaultOutcome(counts);
  // The tabs count what the person and kind filters leave. The bar counts everything.
  const tabCounts = outcomeCounts(
    filterCompared(pairs, { ...query, outcome: undefined })
  );
  const shown = filterCompared(pairs, { ...query, outcome: tab });
  const { segments, shortened } = outcomeSegments(counts);
  const deltas = checkRateDeltas(a, b);
  const rubric = rubricDeltas(a, b);
  const sameSetup = a.setupId === b.setupId && a.sweepId === b.sweepId;
  return (
    <>
      {sameSetup ? (
        <Alert>
          <AlertTitle>Both sides are the same setup</AlertTitle>
          <AlertDescription>Pick a different setup for B.</AlertDescription>
        </Alert>
      ) : null}
      <DifferenceRow
        differences={setupDifferences(a.setup, b.setup)}
        shared={sharedView(a, b)}
      />
      <DeltaTiles tiles={deltaTiles(a, b, summaries.a.limits, summaries)} />
      <OutcomePanel
        compared={counts.compared}
        notes={notesOf(pairs, counts)}
        segments={segments}
        shortened={shortened}
      />
      <PanelRow>
        <FailureChangePanel
          groups={changeGroups(deltas)}
          range={changeRange(deltas)}
          sentence={failureChangeSentence(deltas)}
          unchanged={unchangedChecks(deltas)}
        />
        <RubricChangePanel domain={rubricChangeDomain(rubric)} rows={rubric} />
      </PanelRow>
      <CompareItems
        a={a}
        b={b}
        counts={tabCounts}
        // The pickers keep the page mounted. A new pair of setups gets fresh
        // save buttons, so a "Saved" from the last pair does not carry over.
        key={`${a.sweepId}~${a.setupId}|${b.sweepId}~${b.setupId}`}
        options={filterOptions(pairs)}
        outcome={tab}
        pairs={shown}
        query={query}
        sweepId={sweepId}
        training={training}
      />
    </>
  );
}

/**
 * Two setups side by side: what differs, five numbers, what happened to each
 * item, how the failure rates and rubric scores moved, and the items
 * themselves, with both replies a click away.
 */
export function CompareView({
  bSweep,
  query,
  sweep,
  sweepLabel,
  sweeps,
  training,
}: {
  /** B's sweep. The same as `sweep` when B is in A's sweep. Null when the sweep named in `bsweep` is not found. */
  bSweep: SweepData | null;
  query: CompareQuery;
  /** The sweep in the route, which is A's. */
  sweep: SweepData;
  sweepLabel: string;
  /** Every sweep the pickers offer. */
  sweeps: readonly SweepChoice[];
  /** What saves a pair for fine-tuning. Leave it out and the page draws no save button. */
  training?: CompareTraining;
}) {
  const { summary } = sweep;
  const bSummary = bSweep?.summary;
  const a = readableReport(sweep, query.a);
  const b = readableReport(bSweep, query.b);
  const choices = {
    a: summary.kind === "ok" ? setupChoices(summary.value, sweep.reports) : [],
    b:
      bSweep !== null && bSummary?.kind === "ok"
        ? setupChoices(bSummary.value, bSweep.reports)
        : [],
  };
  // Opening a sweep of two setups comes back here, so its name is no link.
  const crumb =
    summary.kind === "ok" &&
    sweepDestination(summary.value, sweep.reports).kind === "redirect"
      ? { label: sweepLabel }
      : { href: sweepHref(sweep.id), label: sweepLabel };
  // A new pair of setups starts on the tab that fits it.
  const rest = filterParams({ ...query, outcome: undefined });
  return (
    <>
      <PageHeader
        crumbs={[{ href: "/", label: "Sweeps" }, crumb, { label: "Compare" }]}
        facts={
          summary.kind === "ok"
            ? sweepFacts(summary.value, { named: true })
            : undefined
        }
        tip={{ content: tip, label: "About compare" }}
        title="Compare"
      />
      {summary.kind === "ok" ? (
        <JudgeCheckMisses
          misses={summary.value.judgeCheckMisses}
          passed={summary.value.judgeCheckPassed}
        />
      ) : null}
      {summary.kind === "ok" ? (
        <ComparePicker
          sides={{
            a: { setups: choices.a, sweepId: sweep.id },
            b: { setups: choices.b, sweepId: query.bsweep ?? sweep.id },
          }}
          state={{
            a: query.a,
            b: query.b,
            bsweep: query.bsweep,
            params: rest,
            sweepId: sweep.id,
          }}
          sweeps={sweeps}
        />
      ) : (
        <ReportProblem
          kind={summary.kind}
          message={summary.message}
          what="sweep summary"
        />
      )}
      {bSweep === null ? (
        <Alert variant="destructive">
          <AlertTitle>Sweep B was not found</AlertTitle>
          <AlertDescription>
            No sweep has the id {query.bsweep}. Pick another sweep for B.
          </AlertDescription>
        </Alert>
      ) : null}
      {bSummary !== undefined && bSummary.kind !== "ok" ? (
        <ReportProblem
          kind={bSummary.kind}
          message={bSummary.message}
          what="summary of sweep B"
        />
      ) : null}
      {summary.kind === "ok" && (a === undefined || b === undefined) ? (
        <Panel>
          <p>
            <b className="font-semibold">Pick two setups.</b>{" "}
            <span className="text-muted-foreground">
              {choices.a.length + choices.b.length < 2
                ? "A sweep needs a setup with a readable report to be compared."
                : "Choose a setup for A and one for B."}
            </span>
          </p>
        </Panel>
      ) : null}
      {summary.kind === "ok" && a !== undefined && b !== undefined ? (
        <Comparison
          a={a}
          b={b}
          query={query}
          summaries={{
            a: summary.value,
            b: readable(bSummary),
          }}
          sweepId={sweep.id}
          training={training}
        />
      ) : null}
    </>
  );
}
