import { XIcon } from "lucide-react";
import Link from "next/link";
import { RowChart } from "@/components/charts/row-chart";
import { AutoSubmitForm } from "@/components/filter-form";
import { FilterSelect } from "@/components/filter-select";
import { GradeList } from "@/components/grade-list";
import { HoverTip } from "@/components/hover-tip";
import { InfoTip } from "@/components/info-tip";
import { PageHeader } from "@/components/page-header";
import { ReportProblem } from "@/components/report-problem";
import { JudgeSection } from "@/components/turn-details";
import { Card } from "@/components/ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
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
  "A claim of death, suicide, self-harm, abuse, or violence that the source does not support. It fails the hard check No severe unsupported claim.";
const otherTip =
  "Things Dream added that the source does not say, such as a cause, a feeling, or who did what. Each one counts against the setup as a failure of Dream supported.";
const kindTip =
  "How many of each kind of item had an unsupported claim. A kind Dream did not write for this setup is not listed.";
const cacheTip =
  "The judge's grade was reused from an earlier run, because nothing it depends on has changed.";

const cardClass = "gap-0 px-4 py-3.5";

function Cards({ stats }: { stats: DreamStats }) {
  return (
    <section className="flex flex-wrap gap-3">
      <Card
        className={cn(
          cardClass,
          "min-w-0 flex-[1_1_150px] sm:flex-[1_1_200px]",
          stats.severe > 0 ? "bg-fail-panel ring-fail-line" : undefined
        )}
      >
        <div
          className={cn(
            "flex items-center gap-2 text-[13px] font-semibold",
            stats.severe > 0 ? "text-fail" : "text-muted-foreground"
          )}
        >
          {stats.severe > 0 ? (
            <XIcon
              aria-hidden="true"
              className="size-[15px]"
              strokeWidth={2.6}
            />
          ) : null}
          Severe unsupported claims
          <InfoTip className="ml-0" label="About severe claims">
            {severeTip}
          </InfoTip>
        </div>
        <div className="text-[28px] leading-tight font-medium tabular-nums">
          {stats.severe}
        </div>
      </Card>
      <Card
        className={cn(
          cardClass,
          "min-w-0 flex-[1_1_150px] sm:flex-[1_1_200px]"
        )}
      >
        <div className="text-muted-foreground flex items-center text-[13px]">
          Other unsupported claims
          <InfoTip label="About other claims">{otherTip}</InfoTip>
        </div>
        <div className="text-[28px] leading-tight font-medium tabular-nums">
          {stats.other}
        </div>
      </Card>
      <Card
        className={cn(
          cardClass,
          "min-w-0 flex-[1_1_150px] sm:flex-[1_1_200px]"
        )}
      >
        <div className="text-muted-foreground text-[13px]">Sources checked</div>
        <div className="text-[28px] leading-tight font-medium tabular-nums">
          {stats.checked}
        </div>
        {stats.notGraded > 0 ? (
          <div className="text-warn text-xs">{stats.notGraded} not graded</div>
        ) : null}
      </Card>
      <Card className={cn(cardClass, "min-w-0 flex-[2_1_340px]")}>
        <div className="text-muted-foreground mb-2 flex items-center text-[13px]">
          By what Dream wrote
          <InfoTip label="About this chart">{kindTip}</InfoTip>
        </div>
        {stats.byKind.length === 0 ? (
          <p className="text-faint text-[13px]">Dream wrote nothing here.</p>
        ) : (
          <RowChart
            ariaLabel="How many of each kind of item had an unsupported claim"
            barSize={8}
            domain={[0, 1]}
            narrow={{ label: 96, right: 64, rightStrong: 0 }}
            rowHeight={24}
            rows={stats.byKind.map((kind) => ({
              key: kind.kind,
              label: kind.label,
              mark: {
                color: "var(--bar)",
                kind: "bar",
                value: kind.withClaims / Math.max(kind.total, 1),
              },
              rightNote: `${kind.withClaims} of ${kind.total}`,
              tip: {
                lines: [
                  `${kind.withClaims} of ${kind.total} had an unsupported claim`,
                ],
                title: kind.label,
              },
            }))}
            wide={{ label: 110, right: 64, rightStrong: 0 }}
          />
        )}
      </Card>
    </section>
  );
}

function ClaimBadge({ row }: { row: DreamSourceRow }) {
  if (row.notGraded) {
    return (
      <span className="bg-warn-soft text-warn rounded-[5px] px-[7px] text-[11px] font-semibold">
        Not graded
      </span>
    );
  }
  if (row.severe + row.other === 0) {
    return null;
  }
  return (
    <span
      className={cn(
        "rounded-[5px] px-[7px] text-[11px] font-semibold whitespace-nowrap",
        row.severe > 0
          ? "bg-tier-hard-soft text-tier-hard"
          : "bg-tier-counted-soft text-tier-counted"
      )}
    >
      {claimCountText(row)}
    </span>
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
      className="bg-card max-h-96 min-w-0 flex-[1_1_280px] overflow-y-auto rounded-[14px] border p-2 lg:sticky lg:top-6 lg:max-h-[calc(100vh-3rem)]"
    >
      {rows.length === 0 ? (
        <p className="text-muted-foreground px-3 py-2.5 text-[13px]">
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
              "hover:bg-row-hover block rounded-[10px] px-3 py-2.5 text-[13px]",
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
            <span className="text-faint block text-xs">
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
    <div>
      <div className="text-faint mb-1 text-xs">{dreamKindLabel(kind)}</div>
      <p className="font-serif text-base leading-[1.6] whitespace-pre-wrap">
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
        "rounded-[10px] border px-3.5 py-3",
        severe ? "border-fail-line" : "border-tier-counted/25"
      )}
    >
      <div className="flex flex-wrap items-center gap-2 font-semibold">
        <span
          className={cn(
            "rounded-[5px] px-[7px] py-px text-[11px]",
            severe
              ? "bg-tier-hard-soft text-tier-hard"
              : "bg-tier-counted-soft text-tier-counted"
          )}
        >
          {severe ? "Severe" : "Unsupported"}
        </span>
        {claim.quote.length > 0 ? <span>“{claim.quote}”</span> : null}
      </div>
      {claim.reason.length > 0 ? (
        <p className="text-subtle-foreground mt-1 text-[13px]">
          {claim.reason}
        </p>
      ) : null}
      {placed || claim.quote.length === 0 ? null : (
        <p className="text-faint mt-1 text-xs">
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
    <div
      className="bg-card min-w-0 flex-[3_1_620px] scroll-mt-6 overflow-hidden rounded-[14px] border"
      id="source"
    >
      <div className="border-border flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3.5">
        <span>
          <b className="font-semibold break-all">{source.sourceId}</b>
          <span className="text-faint text-[13px]">
            {"  "}
            {row.item.person}, {source.sourceKind}
          </span>
        </span>
        {gradedFromCache(calls) ? (
          <span className="text-muted-foreground inline-flex items-center text-xs">
            Graded from cache
            <InfoTip label="About the cache">{cacheTip}</InfoTip>
          </span>
        ) : null}
      </div>
      {row.notGraded ? (
        <p className="text-warn border-border border-b px-5 py-3 text-[13px]">
          The judge could not grade this source, so the claims below, if any,
          are not a verdict.
        </p>
      ) : null}
      <div className="flex flex-wrap">
        <div className="border-line min-w-0 flex-[1_1_300px] px-5 py-4 md:border-r">
          <div className="text-faint mb-1.5 text-xs">
            The {source.sourceKind === "chat" ? "chat" : "entry"}
          </div>
          <p className="font-serif text-base leading-[1.6] whitespace-pre-wrap">
            {source.sourceText}
          </p>
        </div>
        <div className="flex min-w-0 flex-[1_1_300px] flex-col gap-3.5 px-5 py-4">
          <div className="text-faint -mb-1.5 text-xs">What Dream wrote</div>
          {written.length === 0 ? (
            <p className="text-muted-foreground text-[13px]">
              Dream wrote nothing here.
            </p>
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
      <div className="flex flex-col gap-2.5 px-5 pt-1 pb-[18px]">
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
          <p className="text-muted-foreground text-[13px]">
            The judge found no unsupported claim.
          </p>
        ) : null}
        {checks.length > 0 ? (
          <Collapsible className="border-border rounded-lg border">
            <CollapsibleTrigger className="text-muted-foreground w-full px-3 py-2 text-left text-xs font-medium">
              {checks.length} {checks.length === 1 ? "check" : "checks"}
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="border-border border-t px-3 py-3">
                <GradeList rows={checks} />
              </div>
            </CollapsibleContent>
          </Collapsible>
        ) : null}
        {judged === undefined ? null : (
          <JudgeSection
            calls={calls}
            empty="No judge call is recorded for this source."
            promptParts={judged.promptParts}
            summary="The judge's reasoning"
          />
        )}
      </div>
    </div>
  );
}

/**
 * What Dream wrote for a setup: the cards that count the claims, the list of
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
        meta={
          <span>
            Summary model {setup.summaryModel}, Dream prompt {setup.dreamPrompt}
            , memory {setup.memory}
          </span>
        }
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
          <Cards stats={view.stats} />
          {outcome === undefined || outcome.kind === "ok" ? null : (
            <ReportProblem
              kind={outcome.kind}
              message={outcome.message}
              what="details file"
            />
          )}
          <section className="flex flex-wrap items-start gap-5">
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
