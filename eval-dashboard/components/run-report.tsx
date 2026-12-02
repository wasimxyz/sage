import Link from "next/link";
import { CategoryCard } from "@/components/category-card";
import { ChatScoresList } from "@/components/chat-scores-list";
import { DurationHistograms } from "@/components/duration-histograms";
import { FailuresList, parseFailureFilter } from "@/components/failures-list";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { infraFailureCount } from "@/lib/reports/assemble.ts";
import { formatClock, formatDuration, passRate } from "@/lib/reports/format.ts";
import type { EvalReport } from "@/lib/reports/types.ts";

export function RunReport({
  category,
  report,
}: {
  category?: string;
  report: EvalReport;
}) {
  const rate = passRate(report.run.passed, report.run.total);
  const infra = infraFailureCount(report.failures);
  const quality = report.failures.length - infra;
  const endedAt = report.run.endedAt ?? report.run.startedAt;
  const filter = parseFailureFilter(category);

  return (
    <div className="flex flex-col gap-8">
      <Link
        className="text-muted-foreground w-fit text-sm underline-offset-4 hover:underline"
        href="/"
      >
        ← Back to overview
      </Link>

      <div className="flex flex-wrap items-start justify-between gap-6">
        <div className="flex min-w-60 flex-1 flex-col gap-2">
          <h1 className="text-2xl font-medium tracking-tight">
            eve eval report
          </h1>
          <p className="text-muted-foreground font-mono text-sm">
            <span className="text-foreground">{report.models.chatModel}</span>{" "}
            chat ·{" "}
            <span className="text-foreground">{report.models.dreamModel}</span>{" "}
            dream ·{" "}
            <span className="text-foreground">{report.models.embedModel}</span>{" "}
            embeddings
          </p>
          <p className="text-muted-foreground text-sm">
            {formatClock(report.run.startedAt)} → {formatClock(endedAt)} ·{" "}
            {formatDuration(report.run.suiteSeconds)} suite time ·{" "}
            {report.run.platform}
          </p>
        </div>
        <div className="text-right">
          <p className="text-4xl font-medium tracking-tight">{rate}%</p>
          <p className="text-muted-foreground font-mono text-sm">
            {report.run.passed} / {report.run.total} passed
          </p>
        </div>
      </div>

      {report.failures.length > 0 ? (
        <Alert>
          <AlertTitle>What actually went wrong</AlertTitle>
          <AlertDescription>
            {infra} of {report.failures.length} failures never produced an
            answer for the judge to grade: the chat model returned an error or
            timed out.
            {quality > 0
              ? ` ${quality} failure${quality === 1 ? "" : "s"} reflect a quality miss.`
              : " No quality misses were recorded."}
          </AlertDescription>
        </Alert>
      ) : (
        <Alert>
          <AlertTitle>All hard checks passed</AlertTitle>
          <AlertDescription>
            Every non-skipped eval finished its gates. Chat factuality scores
            are tracked data on each Chat row. They do not fail the run.
          </AlertDescription>
        </Alert>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {report.categories.map((item) => (
          <CategoryCard
            category={item}
            href={
              item.failed > 0
                ? `/runs/${report.id}?category=${item.id}#failures`
                : undefined
            }
            key={item.id}
          />
        ))}
      </div>

      <section className="flex scroll-mt-8 flex-col gap-4" id="chat-scores">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-base font-medium">Chat scores</h2>
          <p className="text-muted-foreground text-sm">
            Factuality on every Chat turn, including passes
          </p>
        </div>
        <ChatScoresList scores={report.chatScores} />
      </section>

      <section className="flex scroll-mt-8 flex-col gap-4" id="failures">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-base font-medium">Failures</h2>
          <p className="text-muted-foreground text-sm">
            Open a row for the assertion trail
          </p>
        </div>
        <FailuresList
          categories={report.categories}
          failures={report.failures}
          filter={filter}
          runId={report.id}
        />
      </section>

      <section className="flex flex-col gap-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-base font-medium">Passed</h2>
          <p className="text-muted-foreground text-sm">
            How long passed evals took. Chat scores are in the list above.
          </p>
        </div>
        <DurationHistograms report={report} />
      </section>

      <section className="flex flex-col gap-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-base font-medium">Journal fixture</h2>
          <p className="text-muted-foreground text-sm">
            Scenarios chat and retrieval questions are grounded in
          </p>
        </div>
        <Card>
          <CardContent className="flex flex-col gap-3">
            <FixtureTable report={report} />
          </CardContent>
        </Card>
      </section>

      <section className="flex flex-col gap-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-base font-medium">Session log</h2>
          <p className="text-muted-foreground text-sm">
            {report.run.app} on {report.run.platform}
          </p>
        </div>
        <Card>
          <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <LogField
              label="App session"
              value={`${formatClock(report.run.startedAt)} – ${formatClock(endedAt)}`}
            />
            <LogField
              label="Wall clock"
              value={
                report.run.sessionSeconds === undefined
                  ? "—"
                  : formatDuration(report.run.sessionSeconds)
              }
            />
            <LogField
              label="Suite time"
              value={formatDuration(report.run.suiteSeconds)}
            />
            <LogField label="Platform" value={report.run.platform} />
          </CardContent>
        </Card>
      </section>
    </div>
  );
}

function FixtureTable({ report }: { report: EvalReport }) {
  return (
    <>
      <div className="overflow-x-auto">
        <Table className="w-full caption-bottom text-sm">
          <TableHeader>
            <TableRow className="border-b">
              <TableHead className="text-muted-foreground h-10 px-2 text-left font-medium">
                Scenario
              </TableHead>
              <TableHead className="text-muted-foreground h-10 px-2 text-left font-medium">
                Type
              </TableHead>
              <TableHead className="text-muted-foreground h-10 px-2 text-left font-medium">
                Entries
              </TableHead>
              <TableHead className="text-muted-foreground h-10 px-2 text-left font-medium">
                Matched to a failing prompt
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {report.scenarios.map((scenario) => (
              <TableRow className="border-b" key={scenario.id}>
                <TableCell className="p-2 font-mono font-medium">
                  {scenario.id}
                </TableCell>
                <TableCell className="p-2">
                  <Badge variant="outline">{scenario.kind}</Badge>
                </TableCell>
                <TableCell className="p-2">{scenario.entries}</TableCell>
                <TableCell className="text-muted-foreground p-2">
                  {scenario.matchedPrompts.length > 0 ? (
                    <div className="flex flex-col gap-1">
                      {scenario.matchedPrompts.map((prompt) => (
                        <span key={prompt}>“{prompt}”</span>
                      ))}
                    </div>
                  ) : (
                    <span className="italic">
                      no failing prompt matched this theme
                    </span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {report.unmatchedPrompts.length > 0 ? (
        <p className="text-muted-foreground text-xs">
          {report.unmatchedPrompts.length} failing prompt
          {report.unmatchedPrompts.length === 1 ? "" : "s"} did not map to a
          known scenario: {report.unmatchedPrompts.join(", ")}.
        </p>
      ) : null}
    </>
  );
}

function LogField({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-muted-foreground text-xs">{label}</p>
      <p className="font-mono text-sm">{value}</p>
    </div>
  );
}
