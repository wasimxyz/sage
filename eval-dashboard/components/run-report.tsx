import Link from "next/link";
import { ChatScoresList } from "@/components/chat-scores-list";
import {
  DataTable,
  numberCell,
  TBody,
  Td,
  THead,
  Th,
  Tr,
} from "@/components/data-table";
import { DurationHistograms } from "@/components/duration-histograms";
import { FailuresList, parseFailureFilter } from "@/components/failures-list";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { PassRate } from "@/components/pass-rate";
import { infraFailureCount } from "@/lib/reports/assemble.ts";
import {
  formatClock,
  formatDuration,
  formatTime,
  passRate,
} from "@/lib/reports/format.ts";
import type { EvalReport } from "@/lib/reports/types.ts";

/** What went wrong in a sentence or two: failures with no answer to grade, and answers that missed. */
function outcomeText(report: EvalReport): string {
  if (report.failures.length === 0) {
    return "Every test that ran passed its checks. Chat factuality scores do not fail a run.";
  }
  const infra = infraFailureCount(report.failures);
  const quality = report.failures.length - infra;
  const missed =
    quality > 0
      ? `${quality} ${quality === 1 ? "failure is a wrong answer" : "failures are wrong answers"}.`
      : "No answer was wrong.";
  return `${infra} of ${report.failures.length} failures never produced an answer to grade, because the chat model returned an error or timed out. ${missed}`;
}

/** One run from before sweeps: its pass rate by kind of test, its scores and failures, and how long it took. */
export function RunReport({
  category,
  report,
}: {
  category?: string;
  report: EvalReport;
}) {
  const { models, run } = report;
  const endedAt = run.endedAt ?? run.startedAt;
  return (
    <>
      <PageHeader
        crumbs={[{ href: "/", label: "Sweeps" }, { label: "Older run" }]}
        facts={[
          `Dream ${models.dreamModel}`,
          `embeddings ${models.embedModel}`,
          `${formatClock(run.startedAt)} to ${formatClock(endedAt)}`,
          `${run.passed} of ${run.total} passed, ${passRate(run.passed, run.total)}%`,
        ]}
        title={models.chatModel}
      />

      <Panel title="Results by kind of test">
        <p>{outcomeText(report)}</p>
        <CategoryTable report={report} />
      </Panel>

      <Panel
        id="chat-scores"
        note="Factuality on every Chat turn, including passes"
        title="Chat scores"
      >
        <ChatScoresList scores={report.chatScores} />
      </Panel>

      <Panel
        id="failures"
        note={
          report.failures.length === 0
            ? undefined
            : `${report.failures.length} failed`
        }
        title="Failures"
      >
        <FailuresList
          categories={report.categories}
          failures={report.failures}
          filter={parseFailureFilter(category)}
          runId={report.id}
        />
      </Panel>

      <Panel note="How long each passed test took" title="Passed">
        <DurationHistograms report={report} />
      </Panel>

      <Panel
        note="The journal scenarios the questions are about"
        title="Journal fixture"
      >
        <FixtureTable report={report} />
      </Panel>

      <Panel note={`${run.app} on ${run.platform}`} title="Session log">
        <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(200px,100%),1fr))] gap-4">
          <LogField
            label="App session"
            value={`${formatClock(run.startedAt)} – ${formatClock(endedAt)}`}
          />
          <LogField
            label="Wall clock"
            value={
              run.sessionSeconds === undefined
                ? "—"
                : formatDuration(run.sessionSeconds)
            }
          />
          <LogField
            label="Suite time"
            value={formatDuration(run.suiteSeconds)}
          />
        </dl>
      </Panel>
    </>
  );
}

/** One row for each kind of test. A row with failures links to them. */
function CategoryTable({ report }: { report: EvalReport }) {
  return (
    <DataTable minWidth={640}>
      <THead>
        <Tr className="hover:bg-transparent">
          <Th scope="col">Kind of test</Th>
          <Th className="text-right" scope="col">
            Passed
          </Th>
          <Th scope="col">Pass rate</Th>
          <Th className="text-right" scope="col">
            Average time
          </Th>
          <Th className="text-right" scope="col">
            Slowest
          </Th>
        </Tr>
      </THead>
      <TBody>
        {report.categories.map((category) => (
          <Tr key={category.id}>
            <Td className="font-semibold">
              {category.failed > 0 ? (
                <Link
                  className="underline-offset-4 hover:underline"
                  href={`/runs/${report.id}?category=${category.id}#failures`}
                >
                  {category.label}
                </Link>
              ) : (
                category.label
              )}
            </Td>
            <Td className={numberCell}>
              {category.passed} of {category.total}
            </Td>
            <Td>
              <PassRate passed={category.passed} total={category.total} />
            </Td>
            <Td className={numberCell}>{formatTime(category.avg)}</Td>
            <Td className={numberCell}>{formatTime(category.max)}</Td>
          </Tr>
        ))}
      </TBody>
    </DataTable>
  );
}

function FixtureTable({ report }: { report: EvalReport }) {
  const unmatched = report.unmatchedPrompts;
  return (
    <>
      <DataTable minWidth={640}>
        <THead>
          <Tr className="hover:bg-transparent">
            <Th scope="col">Scenario</Th>
            <Th scope="col">Type</Th>
            <Th className="text-right" scope="col">
              Entries
            </Th>
            <Th scope="col">Failing questions about it</Th>
          </Tr>
        </THead>
        <TBody>
          {report.scenarios.map((scenario) => (
            <Tr key={scenario.id}>
              <Td className="font-semibold">{scenario.id}</Td>
              <Td>{scenario.kind}</Td>
              <Td className={numberCell}>{scenario.entries}</Td>
              <Td className="text-muted-foreground">
                {scenario.matchedPrompts.length > 0 ? (
                  <ul className="flex flex-col gap-1">
                    {scenario.matchedPrompts.map((prompt) => (
                      <li key={prompt}>“{prompt}”</li>
                    ))}
                  </ul>
                ) : (
                  "None"
                )}
              </Td>
            </Tr>
          ))}
        </TBody>
      </DataTable>
      {unmatched.length > 0 ? (
        <p className="text-muted-foreground text-sm">
          {unmatched.length} failing{" "}
          {unmatched.length === 1 ? "question" : "questions"} did not match a
          scenario: {unmatched.join(", ")}.
        </p>
      ) : null}
    </>
  );
}

function LogField({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-1">
      <dt className="text-muted-foreground text-sm">{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}
