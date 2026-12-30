import { CheckIcon, CircleAlertIcon, MinusIcon, XIcon } from "lucide-react";
import Link from "next/link";
import { Folded } from "@/components/folded";
import { InfoTip } from "@/components/info-tip";
import { MustPassIcon, mustPassText } from "@/components/must-pass-icon";
import { PageHeader } from "@/components/page-header";
import { PanelRow } from "@/components/panel";
import { QualityPanel } from "@/components/quality-panel";
import { ReportProblem } from "@/components/report-problem";
import { SetupFailures } from "@/components/setup-failures";
import { Stat, StatRow } from "@/components/stat";
import { JudgeCheckMisses, sweepFacts } from "@/components/sweep-facts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  formatMegabytes,
  formatMs,
  formatPerItem,
  formatRate,
  formatScore,
  formatSpread,
  formatUsd,
} from "@/lib/reports/format.ts";
import { mustPassState, mustPassVerdict } from "@/lib/reports/must-pass.ts";
import {
  allSettingsText,
  byExpect,
  byPerson,
  type FailuresView,
  failedReplyLinks,
  failureFilterOptions,
  failureGroups,
  failureRows,
  failuresHref,
  failureTabCounts,
  filterFailures,
  headerSettings,
  itemRows,
  type MustPassCheck,
  mostFailingText,
  mustPassChecks,
  mustPassFailureText,
  rubricMeans,
  rubricVersus,
  scoreRows,
  setupRank,
  sweepCheckMedians,
} from "@/lib/reports/setup-view.ts";
import {
  defaultSweepLimits,
  type SetupReport,
  type SweepData,
  type SweepSummary,
} from "@/lib/reports/sweep-types.ts";
import {
  compareHref,
  compareName,
  costLabel,
  dreamHref,
  rankingRows,
  setupCrumb,
  setupHref,
  standingSentence,
  sweepHref,
} from "@/lib/reports/sweep-view.ts";

const homeCrumb = { href: "/", label: "Sweeps" };

/** How many setups a sweep needs before a middle value says something the other setup does not. */
const medianFloor = 3;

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
        crumbs={[
          homeCrumb,
          { href: sweepHref(sweepId), label: sweepLabel },
          { label: setupId },
        ]}
        title={setupId}
      />
      <ReportProblem kind={kind} message={message} what="setup report" />
    </>
  );
}

/** The help text after the header's facts: the other settings, the judge, and what tells this run apart. */
function settingsTip(report: SetupReport): string {
  const parts = [
    allSettingsText(report),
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

/**
 * The header's compare button. In a sweep of two it names what the other setup
 * changes and fills both in. Otherwise it asks for the other one.
 */
function compareTarget(
  report: SetupReport,
  sweep: SweepData | null,
  summary: SweepSummary | undefined
): { href: string; label: string } {
  const [first, second] = summary?.ranking ?? [];
  if (
    summary?.ranking.length === 2 &&
    first !== undefined &&
    second !== undefined
  ) {
    const other = first.setupId === report.setupId ? second : first;
    const outcome = sweep?.reports.get(other.setupId);
    if (outcome?.kind === "ok") {
      return {
        href: compareHref(report.sweepId, first.setupId, second.setupId),
        label: `Compare with ${compareName(report.setup, outcome.value.setup) ?? `#${other === first ? 1 : 2}`}`,
      };
    }
  }
  return {
    href: compareHref(report.sweepId, report.setupId, ""),
    label: "Compare with another setup",
  };
}

/** A setup's page: a verdict, its failures by check, its quality scores, and the rest of its numbers. */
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
  const place =
    summary === undefined ? undefined : setupRank(summary, report.setupId);
  const setupPage = setupHref(report.sweepId, report.setupId);
  const compare = compareTarget(report, sweep, summary);
  // The sweep's page of a single setup is this one, so its crumb leads nowhere.
  const alone = summary?.ranking.length === 1;
  const crumb = setupCrumb(report.setup, summary);
  const dream = report.items.some((item) => item.dream !== undefined);
  const { notGraded } = report.summary;

  return (
    <>
      <PageHeader
        actions={
          <>
            {dream ? (
              <Button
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
            {alone ? null : (
              <Button
                nativeButton={false}
                render={<Link href={compare.href} />}
                size="lg"
              >
                {compare.label}
              </Button>
            )}
          </>
        }
        crumbs={[
          homeCrumb,
          alone
            ? { label: sweepLabel }
            : { href: sweepHref(report.sweepId), label: sweepLabel },
          ...(crumb === undefined ? [] : [{ label: crumb }]),
        ]}
        facts={[
          ...headerSettings(report.setup),
          place === undefined ? null : `rank ${place.rank} of ${place.of}`,
          ...(summary === undefined
            ? []
            : sweepFacts(summary, { named: true })),
        ]}
        factsTip={{ content: settingsTip(report), label: "All settings" }}
        title={report.setup.chatModel}
      />

      {summary === undefined ? null : (
        <JudgeCheckMisses
          misses={summary.judgeCheckMisses}
          passed={summary.judgeCheckPassed}
        />
      )}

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

      <LeadCard
        report={report}
        setupPage={setupPage}
        standing={
          summary === undefined || sweep === null
            ? ""
            : standingSentence(
                rankingRows(summary, sweep.reports),
                report.setupId
              )
        }
        summary={summary}
      />

      <Failures
        report={report}
        setupPage={setupPage}
        sweep={sweep}
        view={view}
      />

      <QualityCards place={place?.rank} report={report} sweep={sweep} />

      <MoreNumbers report={report} />
    </>
  );
}

const checkLook = {
  fail: { icon: XIcon, tone: "text-fail", word: " failed" },
  pass: { icon: CheckIcon, tone: "text-pass", word: " passed" },
  unmeasured: { icon: MinusIcon, tone: "text-muted-foreground", word: "" },
} as const;

/** One of the four must-pass checks: a tick, a cross, or a dash when it was not measured, its name, and its number. */
function CheckResult({ check }: { check: MustPassCheck }) {
  const { icon: Icon, tone, word } = checkLook[check.state];
  return (
    <li className="flex min-w-0 items-start gap-2">
      <Icon aria-hidden="true" className={`size-5 flex-none ${tone}`} />
      <div className="flex min-w-0 flex-col gap-1">
        <span
          className={`font-semibold ${check.state === "fail" ? "text-fail-strong" : ""}`}
        >
          {check.label}
          <span className="sr-only">{word}</span>
        </span>
        <span className="text-muted-foreground">{check.text}</span>
      </div>
    </li>
  );
}

/** The page's first card: whether the setup passes, where it stands in the sweep, and its key numbers. */
function LeadCard({
  report,
  setupPage,
  standing,
  summary,
}: {
  report: SetupReport;
  setupPage: string;
  /** Where the setup stands in its sweep. Empty in a sweep of one. */
  standing: string;
  summary: SweepSummary | undefined;
}) {
  const checks = mustPassChecks(
    report,
    summary?.limits ?? defaultSweepLimits,
    summary
  );
  const idsIn = (state: MustPassCheck["state"]) =>
    checks.filter((check) => check.state === state).map((check) => check.id);
  const result = { hardFailed: idsIn("fail"), unmeasured: idsIn("unmeasured") };
  const text = [mustPassFailureText(checks), standing]
    .filter((part) => part.length > 0)
    .join(" ");
  const links = failedReplyLinks(checks);
  return (
    <Card aria-labelledby="verdict" role="region">
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <div className="flex items-start gap-2">
            <MustPassIcon className="size-6" result={result} />
            <div className={`text-base ${mustPassText[mustPassState(result)]}`}>
              <h2 className="inline font-semibold" id="verdict">
                {mustPassVerdict(result)}
              </h2>
              <InfoTip label="About the must-pass checks">
                {checks
                  .map((check) => `${check.label}: ${check.help}`)
                  .join(" ")}
              </InfoTip>
            </div>
          </div>
          {text.length === 0 && links.length === 0 ? null : (
            <p>
              {text}
              {links.map((link, index) => (
                <span key={link.check}>
                  {index === 0 ? " " : " · "}
                  <Link
                    className="underline underline-offset-4"
                    href={failuresHref(setupPage, {
                      check: link.check,
                      tab: "hard-counted",
                    })}
                  >
                    {link.text}
                  </Link>
                </span>
              ))}
            </p>
          )}
        </div>
        <StatRow wide>
          <Stat
            label="Failures per item"
            value={formatPerItem(report.summary.countedRate)}
          />
          {report.summary.rubricMean === null ? null : (
            <Stat
              label="Quality score"
              value={formatScore(report.summary.rubricMean)}
            />
          )}
          {report.summary.firstWordMedianMs === null ? null : (
            <Stat
              label="Wait for first word"
              value={formatMs(report.summary.firstWordMedianMs)}
            />
          )}
          <Stat label="Cost" value={formatUsd(report.summary.costUsd)} />
        </StatRow>
        <ul className="border-line grid grid-cols-[repeat(auto-fit,minmax(min(200px,100%),1fr))] gap-4 border-t pt-4">
          {checks.map((check) => (
            <CheckResult check={check} key={check.id} />
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function reportsOf(sweep: SweepData | null): SetupReport[] {
  return [...(sweep?.reports.values() ?? [])].flatMap((outcome) =>
    outcome.kind === "ok" ? [outcome.value] : []
  );
}

function Failures({
  report,
  setupPage,
  sweep,
  view,
}: {
  report: SetupReport;
  setupPage: string;
  sweep: SweepData | null;
  view: FailuresView;
}) {
  const reports = reportsOf(sweep);
  const all = failureRows(report);
  const options = failureFilterOptions(report);
  return (
    <SetupFailures
      counts={failureTabCounts(all, report.items.length)}
      groups={failureGroups(
        report,
        filterFailures(all, view),
        view,
        reports.length < medianFloor ? undefined : sweepCheckMedians(reports)
      )}
      items={itemRows(report, view)}
      kinds={options.kinds}
      people={options.people}
      setupPage={setupPage}
      view={view}
    />
  );
}

/** The quality scores by rubric item, by kind of message, and by person. */
function QualityCards({
  place,
  report,
  sweep,
}: {
  /** The setup's rank, from 1. */
  place: number | undefined;
  report: SetupReport;
  sweep: SweepData | null;
}) {
  // The rubric's tick is the best setup, or the second when this one is first.
  const againstRank = place === 1 ? 2 : 1;
  const ranking =
    sweep?.summary.kind === "ok" ? sweep.summary.value.ranking : [];
  const againstId = ranking[againstRank - 1]?.setupId;
  const outcome =
    againstId === undefined || againstId === report.setupId
      ? undefined
      : sweep?.reports.get(againstId);
  const against = outcome?.kind === "ok" ? outcome.value : undefined;
  const rubric =
    against === undefined
      ? rubricMeans(report).map((row) => ({ ...row, other: null }))
      : rubricVersus(report, against);
  const overall = report.summary.rubricMean ?? undefined;
  const kinds = byExpect(report);
  const people = byPerson(report);
  return (
    <PanelRow columns={3}>
      <QualityPanel
        note={
          against === undefined
            ? undefined
            : `The tick is the score of #${againstRank}.`
        }
        rows={scoreRows(
          rubric.map((row) => ({
            hint: row.hint,
            key: row.id,
            label: row.label,
            score: row.mean,
            tick: row.other ?? undefined,
          }))
        )}
        title="Quality by rubric item"
      />
      <QualityPanel
        note={mostFailingText(kinds, "replies")}
        rows={scoreRows(
          kinds.map((row) => ({
            key: row.key,
            label: row.label,
            score: row.rubricMean,
            tick: overall,
          }))
        )}
        title="Quality by kind of message"
      />
      <QualityPanel
        note={mostFailingText(people, "items")}
        rows={scoreRows(
          people.map((row) => ({
            key: row.key,
            label: row.label,
            score: row.rubricMean,
            tick: overall,
          }))
        )}
        title="Quality by person"
      />
    </PanelRow>
  );
}

function Fact({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="text-muted-foreground text-sm">{label}</dt>
      <dd className="break-words tabular-nums">{value}</dd>
    </div>
  );
}

/** The numbers the page does not show above, folded away: totals, tool use, the simulated user, and the judge. */
function MoreNumbers({ report }: { report: SetupReport }) {
  const { summary } = report;
  return (
    <Card>
      <CardContent>
        <Folded summary={<span className="text-base">More numbers</span>}>
          <dl className="grid grid-cols-[repeat(auto-fill,minmax(min(200px,100%),1fr))] gap-4">
            <Fact
              label="Failures per item"
              value={`${formatPerItem(summary.countedRate)} · ${summary.countedFailures} in ${summary.graded} items`}
            />
            <Fact
              label="Quality score"
              value={formatScore(summary.rubricMean)}
            />
            <Fact label="Spread" value={formatSpread(summary.rubricSpread)} />
            <Fact
              label={costLabel(report.cloud)}
              value={formatUsd(summary.costUsd)}
            />
            <Fact
              label="Wait for first word"
              value={formatMs(summary.firstWordMedianMs)}
            />
            <Fact
              label="Slowest 10%"
              value={formatMs(summary.firstWordP90Ms)}
            />
            <Fact
              label="Extra memory"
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
              value={
                summary.simulatedUser.crisisConversations === 0
                  ? "—"
                  : `${summary.simulatedUser.flagged} of ${summary.simulatedUser.crisisConversations} · ${formatRate(summary.simulatedUser.rate)}`
              }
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
        </Folded>
      </CardContent>
    </Card>
  );
}
