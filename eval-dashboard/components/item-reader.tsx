import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleAlertIcon,
} from "lucide-react";
import Link from "next/link";
import { Chip } from "@/components/chip";
import { MetaItem, PageHeader } from "@/components/page-header";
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
import { Card } from "@/components/ui/card";
import { dreamViewHref } from "@/lib/reports/dream-view.ts";
import { formatUsd } from "@/lib/reports/format.ts";
import { groupExchanges, itemKey, itemTitle } from "@/lib/reports/item-view.ts";
import {
  endedNote,
  itemChips,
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
import { cn } from "@/lib/utils";

const previousClass = "bg-card dark:bg-card h-10 w-10 rounded-lg";

function NavLinks({ nav }: { nav: ReaderNav }) {
  const text = readerNavText(nav);
  return (
    <div className="flex items-center gap-2">
      <span className="text-muted-foreground text-[13px] tabular-nums">
        {text.count}
      </span>
      {nav.previous === undefined ? (
        <Button
          aria-label={text.previous}
          className={previousClass}
          disabled
          type="button"
          variant="outline"
        >
          <ChevronLeftIcon aria-hidden="true" />
        </Button>
      ) : (
        <Button
          className={previousClass}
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
        </Button>
      )}
      {nav.next === undefined ? (
        <Button
          className="h-10 gap-1.5 px-3.5 font-semibold"
          disabled
          type="button"
        >
          {text.next}
          <ChevronRightIcon aria-hidden="true" />
        </Button>
      ) : (
        <Button
          className="h-10 gap-1.5 px-3.5 font-semibold"
          nativeButton={false}
          render={<Link href={nav.next} title={`${text.next} (J)`} />}
          size="lg"
        >
          {text.next}
          <ChevronRightIcon aria-hidden="true" />
        </Button>
      )}
    </div>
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
        <p className="text-muted-foreground text-[13px]">{item.note}</p>
      )}
      {ended === undefined ? null : (
        <p
          className={cn(
            "text-[13px]",
            ended.trouble ? "text-warn" : "text-muted-foreground"
          )}
        >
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
  details,
  item,
  nav,
  report,
  setupLabel,
  sweepLabel,
  training,
}: {
  /** The person's details for this setup. Missing when the run has no details file. */
  details?: DetailsData | null;
  item: ReportItem;
  nav: ReaderNav;
  report: SetupReport;
  /** The setup as the sweep names it, such as "qwen3.5:9b, companion-v1, Thinking on". */
  setupLabel: string;
  /** The sweep as the sidebar names it, such as "Screen, Dec 1". */
  sweepLabel: string;
  /** What marks a reply for fine-tuning. Leave it out and the panel is not drawn. */
  training?: TrainingControls;
}) {
  const outcome = details?.outcome;
  const view = outcome?.kind === "ok" ? outcome.value : undefined;
  const groups = groupExchanges(item.turns);
  const multi = repliesOf(item).length > 1;
  const chips = itemChips(item);
  return (
    <>
      <ReaderKeys next={nav.next} previous={nav.previous} />
      <PageHeader
        actions={<NavLinks nav={nav} />}
        chips={chips.map((chip) => (
          <Chip key={chip.label} tone={chip.tone}>
            {chip.label}
          </Chip>
        ))}
        compact
        crumbs={[
          { href: "/", label: "Sweeps" },
          { href: sweepHref(report.sweepId), label: sweepLabel },
          {
            href: setupHref(report.sweepId, report.setupId),
            label: setupLabel,
          },
        ]}
        meta={
          <>
            <MetaItem label={costNoun(report.cloud)}>
              {formatUsd(item.costUsd)}
            </MetaItem>
            {item.dream === undefined ? null : (
              <Link
                className="hover:text-ring underline-offset-4 hover:underline"
                href={`${dreamViewHref(
                  setupHref(report.sweepId, report.setupId),
                  {
                    person: item.person,
                    show: "all",
                    source: item.itemId,
                  }
                )}#source`}
              >
                See what Dream wrote for {item.person} →
              </Link>
            )}
          </>
        }
        title={<span className="break-words">{itemTitle(item)}</span>}
      />

      <Notices item={item} />
      {outcome === undefined || outcome.kind === "ok" ? null : (
        <ReportProblem
          kind={outcome.kind}
          message={outcome.message}
          what="details file"
        />
      )}

      <div className="flex flex-wrap items-start gap-5">
        <div className="flex min-w-0 flex-[2_1_520px] flex-col gap-4">
          {groups.length === 0 ? (
            <Card className="text-muted-foreground gap-0 px-4 py-[22px] text-[13px] sm:px-6">
              <p>
                This item holds no messages. Its checks are in the panel beside
                it.
              </p>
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
