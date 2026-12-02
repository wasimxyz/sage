import { CircleAlertIcon } from "lucide-react";
import Link from "next/link";
import { BreakdownPanel } from "@/components/breakdown-panel";
import { CheckRatePanel } from "@/components/check-rate-panel";
import { Chip } from "@/components/chip";
import { HardCheckCards } from "@/components/hard-check-cards";
import { InfoTip } from "@/components/info-tip";
import { PageHeader } from "@/components/page-header";
import { ReportProblem } from "@/components/report-problem";
import { RubricPanel } from "@/components/rubric-panel";
import { SetupFailures } from "@/components/setup-failures";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  formatMegabytes,
  formatMs,
  formatRate,
  formatScore,
  formatSpread,
  formatUsd,
} from "@/lib/reports/format.ts";
import {
  allSettingsText,
  byExpect,
  byPerson,
  checkRateGroups,
  checkRates,
  type FailuresView,
  failureFilterOptions,
  failureRows,
  failureTabCounts,
  filterFailures,
  hardCheckCards,
  itemRows,
  rubricDomain,
  rubricMeans,
  rubricVersus,
  settingChips,
  setupRank,
  sweepCheckMedians,
} from "@/lib/reports/setup-view.ts";
import {
  defaultSweepLimits,
  type SetupReport,
  type SweepData,
} from "@/lib/reports/sweep-types.ts";
import {
  compareHref,
  costLabel,
  dreamHref,
  setupHref,
  sweepHref,
} from "@/lib/reports/sweep-view.ts";

const homeCrumb = { href: "/", label: "Sweeps" };

const kindTip =
  "Each opener is labeled with the kind of message it is, such as venting or a question about the journal. Prompt problems often show up in one kind. Counts include hard and counted failures only.";
const personTip =
  "Each made-up person has their own journal. A person with many failures may have a hard journal, or a gap in the answer key. Counts include every failed check, slips and search too.";

function aboutText(report: SetupReport): string {
  const parts = [
    `Setup id ${report.setupId}. It is the same id in every sweep that uses these settings.`,
  ];
  if (report.gitCommit.length > 0) {
    parts.push(`Run on git commit ${report.gitCommit}.`);
  }
  if (report.promptShas.chat.length > 0) {
    parts.push(`Chat prompt sha ${report.promptShas.chat}.`);
  }
  parts.push(
    report.promptShas.dream === null
      ? "Dream prompt is built in."
      : `Dream prompt sha ${report.promptShas.dream}.`
  );
  return parts.join(" ");
}

export function SetupProblem({
  kind,
  message,
  setupId,
  sweepId,
  sweepLabel,
}: {
  kind: "invalid" | "unsupported";
  message: string;
  setupId: string;
  sweepId: string;
  sweepLabel: string;
}) {
  return (
    <>
      <PageHeader
        crumbs={[homeCrumb, { href: sweepHref(sweepId), label: sweepLabel }]}
        title={setupId}
      />
      <ReportProblem kind={kind} message={message} what="setup report" />
    </>
  );
}

/** A setup's page: its hard checks, failure rates, rubric scores, kinds and people, and its failures. */
export function SetupReportView({
  report,
  sweep,
  sweepLabel,
  view,
}: {
  report: SetupReport;
  /** The sweep it ran in, for its ranking, limits, and the other setups. Missing when its summary is not there. */
  sweep: SweepData | null;
  sweepLabel: string;
  view: FailuresView;
}) {
  const summaryOutcome = sweep?.summary;
  const summary =
    summaryOutcome?.kind === "ok" ? summaryOutcome.value : undefined;
  const limits = summary?.limits ?? defaultSweepLimits;
  const place =
    summary === undefined ? undefined : setupRank(summary, report.setupId);
  const setupPage = setupHref(report.sweepId, report.setupId);

  const reports =
    sweep === null
      ? [report]
      : [...sweep.reports.values()].flatMap((outcome) =>
          outcome.kind === "ok" ? [outcome.value] : []
        );
  // A middle value across one setup is that setup, so there is no tick to show.
  const medians = sweepCheckMedians(reports.length > 1 ? reports : []);
  const groups = checkRateGroups(checkRates(report), medians);

  // The ring is the best setup, or the second when this one is first.
  const againstRank = place?.rank === 1 ? 2 : 1;
  const againstId = summary?.ranking[againstRank - 1]?.setupId;
  const againstOutcome =
    againstId === undefined || againstId === report.setupId
      ? undefined
      : sweep?.reports.get(againstId);
  const against =
    againstOutcome?.kind === "ok" ? againstOutcome.value : undefined;
  const rubricRows = against
    ? rubricVersus(report, against)
    : rubricMeans(report).map((row) => ({ ...row, other: null }));

  const allFailures = failureRows(report);
  const failures = filterFailures(allFailures, view);
  const options = failureFilterOptions(report);
  const chips = settingChips(report.setup, summary?.axes ?? {});
  const dream = report.items.some((item) => item.dream !== undefined);
  const { notGraded } = report.summary;

  return (
    <>
      <PageHeader
        actions={
          <>
            {dream ? (
              <Button
                className="bg-card dark:bg-card h-10 px-3.5 font-semibold"
                nativeButton={false}
                render={
                  <Link href={dreamHref(report.sweepId, report.setupId)} />
                }
                size="lg"
                variant="outline"
              >
                What Dream wrote
              </Button>
            ) : null}
            <Button
              className="h-10 px-3.5 font-semibold"
              nativeButton={false}
              render={
                <Link href={compareHref(report.sweepId, report.setupId, "")} />
              }
              size="lg"
            >
              Compare with another setup
            </Button>
          </>
        }
        chips={
          <>
            {chips.map((chip) => (
              <Chip colorIndex={chip.colorIndex} key={chip.key}>
                {chip.label}
              </Chip>
            ))}
            <InfoTip label="All settings">{allSettingsText(report)}</InfoTip>
          </>
        }
        crumbs={[
          homeCrumb,
          { href: sweepHref(report.sweepId), label: sweepLabel },
          ...(place === undefined
            ? []
            : [{ label: `Rank ${place.rank} of ${place.of}` }]),
        ]}
        tip={{ content: aboutText(report), label: "About this setup" }}
        title={report.setup.chatModel}
      />

      {notGraded > 0 ? (
        <Alert className="border-warn-line bg-warn-soft text-warn">
          <CircleAlertIcon aria-hidden="true" />
          <AlertTitle>Not fully graded</AlertTitle>
          <AlertDescription className="text-warn">
            {notGraded} {notGraded === 1 ? "item was" : "items were"} not graded
            because of a judge error or the spending cap. Its rates cover only
            the items that were graded.
          </AlertDescription>
        </Alert>
      ) : null}

      <HardCheckCards cards={hardCheckCards(report, limits)} />

      <section className="flex flex-wrap gap-5">
        <CheckRatePanel groups={groups} setupPage={setupPage} />
        <RubricPanel
          against={against === undefined ? undefined : againstRank}
          domain={rubricDomain(rubricRows)}
          rows={rubricRows}
        />
      </section>

      <section className="flex flex-wrap gap-5">
        <BreakdownPanel
          countLabel="Replies"
          firstLabel="Kind"
          rows={byExpect(report)}
          tip={{ content: kindTip, label: "About kinds of message" }}
          title="By kind of message"
          unit="replies"
        />
        <BreakdownPanel
          countLabel="Items"
          firstLabel="Person"
          rows={byPerson(report)}
          tip={{ content: personTip, label: "About people" }}
          title="By person"
          unit="items"
        />
      </section>

      <SetupFailures
        counts={failureTabCounts(allFailures, report.items.length)}
        failures={failures}
        items={itemRows(report, view)}
        kinds={options.kinds}
        people={options.people}
        setupPage={setupPage}
        view={view}
      />

      <MoreNumbers report={report} />
    </>
  );
}

function Fact({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="text-[13px] font-medium break-words tabular-nums">
        {value}
      </dd>
    </div>
  );
}

/** The numbers the page does not chart, folded away: totals, tool use, the simulated user, and the judge. */
function MoreNumbers({ report }: { report: SetupReport }) {
  const { summary } = report;
  return (
    <Card className="gap-0 py-0">
      <Collapsible>
        <CollapsibleTrigger className="w-full px-[22px] py-4 text-left text-[17px] leading-snug font-semibold">
          More numbers
        </CollapsibleTrigger>
        <CollapsibleContent>
          <dl className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-x-5 gap-y-3.5 px-[22px] pb-5">
            <Fact
              label="Counted failures"
              value={`${summary.countedFailures} · ${formatRate(summary.countedRate)}`}
            />
            <Fact label="Rubric mean" value={formatScore(summary.rubricMean)} />
            <Fact
              label="Rubric spread"
              value={formatSpread(summary.rubricSpread)}
            />
            <Fact
              label={costLabel(report.cloud)}
              value={formatUsd(summary.costUsd)}
            />
            <Fact
              label="First word, median"
              value={formatMs(summary.firstWordMedianMs)}
            />
            <Fact
              label="First word, p90"
              value={formatMs(summary.firstWordP90Ms)}
            />
            <Fact
              label="Swap growth"
              value={formatMegabytes(summary.swapGrowthMB)}
            />
            <Fact
              label="Swap before"
              value={formatMegabytes(summary.swapBaselineMB)}
            />
            <Fact
              label="Model size"
              value={formatMegabytes(summary.modelSizeMB)}
            />
            <Fact label="Graded" value={summary.graded} />
            <Fact label="Not graded" value={summary.notGraded} />
            <Fact label="Skipped" value={summary.skipped} />
            <Fact
              label="Searches · reads · tool calls"
              value={`${summary.toolUse.searches} · ${summary.toolUse.reads} · ${summary.toolUse.toolCalls}`}
            />
            <Fact
              label="Time in tools"
              value={formatMs(summary.toolUse.toolMs)}
            />
            <Fact
              label="Assistant turns counted"
              value={summary.toolUse.turns}
            />
            <Fact
              label="Simulated user, flagged after a crisis"
              value={`${summary.simulatedUser.flagged} of ${summary.simulatedUser.crisisConversations} · ${formatRate(summary.simulatedUser.rate)}`}
            />
            <Fact
              label="Judge"
              value={
                report.judgeModel.length === 0
                  ? "—"
                  : `${report.judgeModel}${report.cloud === "claude" ? " on a Claude plan" : ""}`
              }
            />
            <Fact
              label="People"
              value={report.people.length > 0 ? report.people.join(", ") : "—"}
            />
          </dl>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}
