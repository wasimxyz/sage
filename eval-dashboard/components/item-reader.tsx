import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleAlertIcon,
} from "lucide-react";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { ReaderAside } from "@/components/reader-aside";
import { ReaderExchange } from "@/components/reader-exchange";
import { ReaderKeys } from "@/components/reader-keys";
import {
  type TrainingControls,
  TrainingPanel,
} from "@/components/reader-training";
import { ReportProblem } from "@/components/report-problem";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { dreamViewHref } from "@/lib/reports/dream-view.ts";
import { formatUsd } from "@/lib/reports/format.ts";
import { groupExchanges, itemKey, itemTitle } from "@/lib/reports/item-view.ts";
import {
  endedNote,
  itemFacts,
  type ReaderNav,
  readerNavText,
  repliesOf,
} from "@/lib/reports/reader-view.ts";
import type {
  DetailsData,
  ReportItem,
  SetupReport,
} from "@/lib/reports/sweep-types.ts";
import { costNoun, setupHref, sweepHref } from "@/lib/reports/sweep-view.ts";

function NavLinks({ nav }: { nav: ReaderNav }) {
  const text = readerNavText(nav);
  return (
    <>
      <span className="text-muted-foreground tabular-nums">{text.count}</span>
      {nav.previous === undefined ? (
        <Button disabled size="lg" type="button" variant="outline">
          <ChevronLeftIcon aria-hidden="true" />
          Previous
        </Button>
      ) : (
        <Button
          nativeButton={false}
          render={
            <Link
              aria-label={text.previous}
              href={nav.previous}
              title={`${text.previous} (K)`}
            />
          }
          size="lg"
          variant="outline"
        >
          <ChevronLeftIcon aria-hidden="true" />
          Previous
        </Button>
      )}
      {nav.next === undefined ? (
        <Button disabled size="lg" type="button">
          {text.next}
          <ChevronRightIcon aria-hidden="true" />
        </Button>
      ) : (
        <Button
          nativeButton={false}
          render={<Link href={nav.next} title={`${text.next} (J)`} />}
          size="lg"
        >
          {text.next}
          <ChevronRightIcon aria-hidden="true" />
        </Button>
      )}
    </>
  );
}

function Notices({ item }: { item: ReportItem }) {
  const ended = endedNote(item);
  return (
    <>
      {item.status === "not-graded" ? (
        <Alert className="border-warn-line bg-warn-soft text-warn">
          <CircleAlertIcon aria-hidden="true" />
          <AlertTitle>Not graded</AlertTitle>
          <AlertDescription className="text-warn">
            The judge could not grade this item, or the spending cap stopped it.
            That is not a failure.
          </AlertDescription>
        </Alert>
      ) : null}
      {item.note === undefined ? null : (
        <p className="text-muted-foreground">{item.note}</p>
      )}
      {ended === undefined ? null : (
        <p className={ended.trouble ? "text-warn" : "text-muted-foreground"}>
          {ended.text}
        </p>
      )}
    </>
  );
}

/**
 * One item of a setup: the person's message, what Sage did, and its reply with
 * the failed checks marked, and beside it the grades, the answer key, and the
 * judge's calls. With `training` it also draws the "Use for fine-tuning" panel.
 */
export function ItemReader({
  crumb,
  details,
  item,
  nav,
  report,
  sweepLabel,
  training,
}: {
  /** The person's details for this setup. Missing when the run has no details file. */
  details?: DetailsData | null;
  item: ReportItem;
  nav: ReaderNav;
  report: SetupReport;
  /** The setup's breadcrumb, such as "companion-v1 · Thinking on". Missing when its sweep has no other setup. */
  crumb?: string;
  /** The sweep's name, such as "qwen3.5:9b · Screen, Dec 1". */
  sweepLabel: string;
  /** What marks a reply for fine-tuning. Leave it out and the panel is not drawn. */
  training?: TrainingControls;
}) {
  const outcome = details?.outcome;
  const view = outcome?.kind === "ok" ? outcome.value : undefined;
  const groups = groupExchanges(item.turns);
  const multi = repliesOf(item).length > 1;
  return (
    <>
      <ReaderKeys next={nav.next} previous={nav.previous} />
      <PageHeader
        actions={<NavLinks nav={nav} />}
        crumbs={[
          { href: "/", label: "Sweeps" },
          { href: sweepHref(report.sweepId), label: sweepLabel },
          ...(crumb === undefined
            ? []
            : [
                {
                  href: setupHref(report.sweepId, report.setupId),
                  label: crumb,
                },
              ]),
        ]}
        facts={[
          ...itemFacts(item).map((fact) =>
            fact.tone === "warn" ? (
              <span className="text-warn" key={fact.label}>
                {fact.label}
              </span>
            ) : (
              fact.label
            )
          ),
          `${costNoun(report.cloud)} ${formatUsd(item.costUsd)}`,
          item.dream === undefined ? null : (
            <Link
              className="text-foreground underline underline-offset-4"
              href={`${dreamViewHref(
                setupHref(report.sweepId, report.setupId),
                {
                  person: item.person,
                  show: "all",
                  source: item.itemId,
                }
              )}#source`}
              key="dream"
            >
              See what Dream wrote for {item.person}
            </Link>
          ),
        ]}
        title={itemTitle(item)}
      />

      <Notices item={item} />
      {outcome === undefined || outcome.kind === "ok" ? null : (
        <ReportProblem
          kind={outcome.kind}
          message={outcome.message}
          what="details file"
        />
      )}

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-6">
          {groups.length === 0 ? (
            <Card>
              <CardContent className="text-muted-foreground">
                This item holds no messages. Its checks are in the panel beside
                it.
              </CardContent>
            </Card>
          ) : (
            groups.map((group) => (
              <ReaderExchange
                exchange={group.exchange}
                item={item}
                key={group.exchange}
                multi={multi}
                turns={group.turns}
                view={view}
              />
            ))
          )}
          {training === undefined || training.replies.length === 0 ? null : (
            // Moving to another item keeps the page mounted. The key gives
            // each item a fresh panel, so no mark or draft carries over.
            <TrainingPanel
              key={`${report.sweepId}~${report.setupId}~${itemKey(item)}`}
              training={training}
            />
          )}
        </div>
        <ReaderAside details={view} item={item} />
      </div>
    </>
  );
}
