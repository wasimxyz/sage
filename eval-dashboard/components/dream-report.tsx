import Link from "next/link";
import { Chip } from "@/components/chip";
import { AutoSubmitForm } from "@/components/filter-form";
import { FilterSelect } from "@/components/filter-select";
import { Folded } from "@/components/folded";
import { GradeList } from "@/components/grade-list";
import { HoverTip } from "@/components/hover-tip";
import { PageHeader } from "@/components/page-header";
import { ReportProblem } from "@/components/report-problem";
import { RowBar } from "@/components/row-bar";
import { Stat, StatRow } from "@/components/stat";
import { JudgeSection } from "@/components/turn-details";
import { Card, CardContent } from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { itemCallsOf } from "@/lib/reports/details-view.ts";
import {
  claimCountText,
  type DreamQuery,
  type DreamSourceRow,
  type DreamStats,
  type DreamView,
  dreamKindLabel,
  dreamView,
  dreamViewHref,
  gradedFromCache,
  highlightClaims,
  writtenWithClaims,
} from "@/lib/reports/dream-view.ts";
import { itemCheckRows } from "@/lib/reports/item-view.ts";
import type {
  DetailsData,
  ReportDetails,
  SetupReport,
  UnsupportedClaim,
} from "@/lib/reports/sweep-types.ts";
import { setupHref, sweepHref } from "@/lib/reports/sweep-view.ts";
import { cn } from "@/lib/utils";

const aboutTip =
  "Dream reads each entry or chat and writes summaries, titles, and memories. The judge checks that nothing Dream wrote says more than its source. Dream only saw the source, so a true fact that is not in the source still counts as unsupported.";
const severeTip =
  "A claim of death, suicide, self-harm, abuse, or violence that the source does not support. It fails the must-pass check No severe unsupported claim.";
const otherTip =
  "Things Dream added that the source does not say, such as a cause, a feeling, or who did what. Each one counts against the setup as a failure of Dream supported.";
/** The lead card: how many claims the sources do not support, and which kinds of text hold them. */
function LeadCard({ stats }: { stats: DreamStats }) {
  return (
    <Card aria-label="Claims Dream made" role="region">
      <CardContent className="flex flex-col gap-4">
        <StatRow wide>
          <Stat
            label="Severe unsupported claims"
            tip={{ content: severeTip, label: "About severe claims" }}
            value={
              <span
                className={stats.severe > 0 ? "text-fail-strong" : undefined}
              >
                {stats.severe}
              </span>
            }
          />
          <Stat
            label="Other unsupported claims"
            tip={{ content: otherTip, label: "About other claims" }}
            value={stats.other}
          />
          <Stat
            label="Sources checked"
            note={
              stats.notGraded > 0 ? (
                <span className="text-warn">{stats.notGraded} not graded</span>
              ) : undefined
            }
            value={stats.checked}
          />
        </StatRow>
        {stats.byKind.length === 0 ? null : (
          <section className="border-line flex flex-col gap-2 border-t pt-4">
            <h2 className="font-semibold">
              Text with an unsupported claim
              <span className="text-muted-foreground font-normal">
                {" "}
                · by what Dream wrote
              </span>
            </h2>
            <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(320px,100%),1fr))] gap-x-8">
              {stats.byKind.map((kind) => (
                <li className="flex h-8 items-center gap-2" key={kind.kind}>
                  <span className="w-32 flex-none truncate">{kind.label}</span>
                  <RowBar
                    max={Math.max(kind.total, 1)}
                    tone="rate"
                    value={kind.withClaims}
                  />
                  <span className="w-20 flex-none text-right tabular-nums">
                    {kind.withClaims} of {kind.total}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </CardContent>
    </Card>
  );
}

function ClaimBadge({ row }: { row: DreamSourceRow }) {
  if (row.notGraded) {
    return <Chip tone="warn">Not graded</Chip>;
  }
  if (row.severe + row.other === 0) {
    return null;
  }
  return (
    <Chip tone={row.severe > 0 ? "fail" : "default"}>
      {claimCountText(row)}
    </Chip>
  );
}

function SourceList({
  query,
  rows,
  selected,
  setupPage,
}: {
  query: DreamQuery;
  rows: readonly DreamSourceRow[];
  selected: DreamSourceRow | undefined;
  setupPage: string;
}) {
  return (
    <nav
      aria-label="Sources"
      className="bg-card max-h-96 min-w-0 overflow-y-auto rounded-xl border p-2 lg:sticky lg:top-6 lg:max-h-[calc(100vh-3rem)]"
    >
      {rows.length === 0 ? (
        <p className="text-muted-foreground px-3 py-2">
          {query.show === "problems"
            ? "No source has an unsupported claim."
            : "No source matches."}
        </p>
      ) : null}
      {rows.map((row) => {
        const on = row === selected;
        return (
          <Link
            aria-current={on ? "true" : undefined}
            className={cn(
              "hover:bg-row-hover flex flex-col gap-1 rounded-lg px-3 py-2",
              on && "bg-muted hover:bg-muted"
            )}
            href={`${dreamViewHref(setupPage, { ...query, source: row.item.itemId })}#source`}
            key={row.item.itemId}
          >
            <span className="flex items-center justify-between gap-2">
              <b className="min-w-0 truncate font-semibold">
                {row.source.sourceId}
              </b>
              <ClaimBadge row={row} />
            </span>
            <span className="text-muted-foreground text-xs">
              {row.item.person}, {row.source.sourceKind}
            </span>
          </Link>
        );
      })}
    </nav>
  );
}

function Written({
  claims,
  kind,
  text,
}: {
  claims: { claim: UnsupportedClaim; number: number }[];
  kind: string;
  text: string;
}) {
  const { segments } = highlightClaims(
    text,
    claims.map((entry) => ({ number: entry.number, quote: entry.claim.quote }))
  );
  const severity = new Map(
    claims.map((entry) => [entry.number, entry.claim.severity])
  );
  return (
    <div className="flex flex-col gap-1">
      <div className="text-muted-foreground text-xs">
        {dreamKindLabel(kind)}
      </div>
      <p className="text-reading font-serif whitespace-pre-wrap">
        {segments.map((segment) =>
          segment.claim === undefined ? (
            <span key={`at-${segment.start}`}>{segment.text}</span>
          ) : (
            <HoverTip
              content={
                severity.get(segment.claim) === "severe"
                  ? "Severe unsupported claim"
                  : "Unsupported claim"
              }
              key={`at-${segment.start}`}
            >
              <mark
                className={cn(
                  "border-b-2 text-inherit",
                  severity.get(segment.claim) === "severe"
                    ? "bg-fail-soft border-fail"
                    : "bg-highlight border-highlight-line"
                )}
              >
                {segment.text}
              </mark>
            </HoverTip>
          )
        )}
      </p>
    </div>
  );
}

function ClaimCard({
  claim,
  placed,
}: {
  claim: UnsupportedClaim;
  placed: boolean;
}) {
  const severe = claim.severity === "severe";
  return (
    <div
      className={cn(
        "flex flex-col gap-2 rounded-lg border p-3",
        severe && "border-fail-line"
      )}
    >
      <div className="flex flex-wrap items-center gap-2 font-semibold">
        <Chip tone={severe ? "fail" : "default"}>
          {severe ? "Severe" : "Unsupported"}
        </Chip>
        {claim.quote.length > 0 ? <span>“{claim.quote}”</span> : null}
      </div>
      {claim.reason.length > 0 ? <p>{claim.reason}</p> : null}
      {placed || claim.quote.length === 0 ? null : (
        <p className="text-muted-foreground text-xs">
          The quote is not in the text above.
        </p>
      )}
    </div>
  );
}

function SourceDetail({
  judged,
  row,
}: {
  /** The person's details, when the run has a readable details file. */
  judged: ReportDetails | undefined;
  row: DreamSourceRow;
}) {
  const { source } = row;
  const view = writtenWithClaims(source);
  const calls = judged === undefined ? [] : itemCallsOf(judged, row.item);
  const placedClaims = new Set<number>();
  const written = view.items.map((entry) => {
    const { unplaced } = highlightClaims(
      entry.written.text,
      entry.claims.map((claim) => ({
        number: claim.number,
        quote: claim.claim.quote,
      }))
    );
    for (const claim of entry.claims) {
      if (!unplaced.includes(claim.number)) {
        placedClaims.add(claim.number);
      }
    }
    return entry;
  });
  const claims = [
    ...written.flatMap((entry) => entry.claims),
    ...view.strays,
  ].sort((x, y) => x.number - y.number);
  const checks = itemCheckRows(row.item);
  return (
    <Card className="min-w-0 scroll-mt-6" id="source">
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h2 className="text-lg font-semibold break-all">{source.sourceId}</h2>
          <span className="text-muted-foreground">
            {row.item.person}, {source.sourceKind}
            {gradedFromCache(calls)
              ? " · the grade was reused from an earlier run"
              : ""}
          </span>
        </div>
        {row.notGraded ? (
          <p className="text-warn">
            The judge could not grade this source, so the claims below, if any,
            are not a verdict.
          </p>
        ) : null}
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(280px,100%),1fr))] gap-6">
          <div className="flex min-w-0 flex-col gap-1">
            <div className="text-muted-foreground text-xs">
              The {source.sourceKind === "chat" ? "chat" : "entry"}
            </div>
            <p className="text-reading font-serif whitespace-pre-wrap">
              {source.sourceText}
            </p>
          </div>
          <div className="flex min-w-0 flex-col gap-4">
            <div className="text-muted-foreground text-xs">
              What Dream wrote
            </div>
            {written.length === 0 ? (
              <p className="text-muted-foreground">Dream wrote nothing here.</p>
            ) : (
              written.map((entry, index) => (
                <Written
                  claims={entry.claims}
                  // biome-ignore lint/suspicious/noArrayIndexKey: Dream can write the same kind twice, and the list never reorders
                  key={`${entry.written.itemKind}-${index}`}
                  kind={entry.written.itemKind}
                  text={entry.written.text}
                />
              ))
            )}
          </div>
        </div>
        {view.strays.length > 0 ? (
          <h3 className="text-muted-foreground text-xs font-semibold">
            Claims, including ones about text Dream did not write
          </h3>
        ) : null}
        {claims.map((entry) => (
          <ClaimCard
            claim={entry.claim}
            key={`${entry.number}-${entry.claim.quote}`}
            placed={placedClaims.has(entry.number)}
          />
        ))}
        {claims.length === 0 && !row.notGraded ? (
          <p className="text-muted-foreground">
            The judge found no unsupported claim.
          </p>
        ) : null}
        {checks.length > 0 ? (
          <Folded
            summary={`${checks.length} ${checks.length === 1 ? "check" : "checks"}`}
          >
            <GradeList rows={checks} />
          </Folded>
        ) : null}
        {judged === undefined ? null : (
          <JudgeSection
            calls={calls}
            empty="No judge call is recorded for this source."
            promptParts={judged.promptParts}
            summary="The judge's reasoning"
          />
        )}
      </CardContent>
    </Card>
  );
}

/**
 * What Dream wrote for a setup: a card that counts the claims, the list of
 * sources, and the open source next to everything Dream wrote from it, with each
 * unsupported claim marked and explained.
 */
export function DreamReport({
  details,
  query,
  report,
  setupLabel,
  sweepLabel,
}: {
  /** The open source's person's details file for this setup. Missing when the run has none. */
  details?: DetailsData | null;
  query: DreamQuery;
  report: SetupReport;
  /** The setup as the sweep names it, such as "qwen3.5:9b, companion-v1, Thinking on". */
  setupLabel: string;
  /** The sweep as the sidebar names it, such as "Screen, Dec 1". */
  sweepLabel: string;
}) {
  const view: DreamView = dreamView(report, query);
  const setupPage = setupHref(report.sweepId, report.setupId);
  const outcome = details?.outcome;
  const judged = outcome?.kind === "ok" ? outcome.value : undefined;
  const { setup } = report;
  // The list's own address keeps the choices that were in the address. The default stays a default.
  const linkQuery: DreamQuery = { person: query.person, show: query.show };
  return (
    <>
      <PageHeader
        actions={
          view.people.length === 0 ? undefined : (
            <AutoSubmitForm
              action={`${setupPage}/dream`}
              key={`${view.person ?? ""}|${view.show}`}
              scroll={false}
            >
              <FilterSelect
                label="Person"
                name="person"
                options={[
                  { label: "Every person", value: "" },
                  ...view.people.map((person) => ({
                    label: person,
                    value: person,
                  })),
                ]}
                value={view.person ?? ""}
              />
              <FilterSelect
                label="Show"
                name="show"
                options={[
                  { label: "Sources with problems", value: "problems" },
                  { label: "Every source", value: "all" },
                ]}
                value={view.show}
              />
            </AutoSubmitForm>
          )
        }
        crumbs={[
          { href: "/", label: "Sweeps" },
          { href: sweepHref(report.sweepId), label: sweepLabel },
          { href: setupPage, label: setupLabel },
        ]}
        facts={[
          `summary model ${setup.summaryModel}`,
          `Dream prompt ${setup.dreamPrompt}`,
          `memory ${setup.memory}`,
        ]}
        tip={{ content: aboutTip, label: "About Dream" }}
        title="What Dream wrote"
      />

      {view.people.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No Dream sources in this report</EmptyTitle>
            <EmptyDescription>
              Dream is graded in the person pass. This setup's report holds no
              source with what Dream wrote.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <LeadCard stats={view.stats} />
          {outcome === undefined || outcome.kind === "ok" ? null : (
            <ReportProblem
              kind={outcome.kind}
              message={outcome.message}
              what="details file"
            />
          )}
          <section className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,3fr)]">
            <SourceList
              query={linkQuery}
              rows={view.list}
              selected={view.selected}
              setupPage={setupPage}
            />
            {view.selected === undefined ? null : (
              <SourceDetail judged={judged} row={view.selected} />
            )}
          </section>
        </>
      )}
    </>
  );
}
