import Link from "next/link";

import { Chip } from "@/components/chip";
import {
  type CompareTraining,
  SavePairButton,
} from "@/components/compare-pair-controls";
import { DreamWritten } from "@/components/dream-written";
import { Folded } from "@/components/folded";
import { ReplyText } from "@/components/reply-text";
import { SideMark } from "@/components/side-mark";
import {
  type ComparedItem,
  coreFailureCount,
  type ItemOutcome,
  itemFindings,
  pairable,
  preferredSide,
  sideName,
} from "@/lib/reports/compare.ts";
import { dreamViewHref, writtenWithClaims } from "@/lib/reports/dream-view.ts";
import {
  exchangeCount,
  exchangeNumbers,
  firstUserMessage,
  highlightReply,
  itemKey,
} from "@/lib/reports/item-view.ts";
import type { ReportItem, SetupReport } from "@/lib/reports/sweep-types.ts";
import { itemHref, setupHref } from "@/lib/reports/sweep-view.ts";

/** The replies of one side. One exchange shows the reply, and a longer conversation shows all of it, folded. */
function Replies({ item }: { item: ReportItem }) {
  const { turns } = item;
  if (turns.length === 0) {
    return null;
  }
  const exchanges = exchangeNumbers(turns);
  const body = (list: readonly (typeof turns)[number][], labelled: boolean) =>
    list.map((turn) => {
      if (turn.role === "user") {
        return (
          <p
            className="bg-muted rounded-lg px-3 py-2 font-serif text-base whitespace-pre-wrap"
            key={turn.position}
          >
            {turn.text}
          </p>
        );
      }
      return (
        <div className="flex flex-col gap-1" key={turn.position}>
          {labelled ? (
            <div className="text-muted-foreground text-sm">
              Sage, exchange {exchanges[turn.position - 1] ?? 1}
            </div>
          ) : null}
          <ReplyText segments={highlightReply(turn).segments} />
        </div>
      );
    });
  if (exchangeCount(turns) <= 1) {
    return (
      <div className="flex flex-col gap-3">
        {body(
          turns.filter((turn) => turn.role !== "user"),
          false
        )}
      </div>
    );
  }
  return (
    <Folded
      contentClassName="gap-3 pt-2"
      summary={`Conversation, ${exchangeCount(turns)} exchanges`}
    >
      {body(turns, true)}
    </Folded>
  );
}

/** Passed or failed, on the must-pass and counted checks, as the tabs above the list count it. */
function Verdict({ item }: { item: ReportItem }) {
  if (item.status !== "graded") {
    return <Chip tone="warn">Not graded</Chip>;
  }
  return coreFailureCount(item) > 0 ? (
    <Chip tone="fail">Failed</Chip>
  ) : (
    <Chip tone="pass">Passed</Chip>
  );
}

/** What the setup wrote for the item: Dream's text with its claims marked, or Chat's replies. */
function Output({ item }: { item: ReportItem }) {
  if (item.dream === undefined) {
    return <Replies item={item} />;
  }
  const { items } = writtenWithClaims(item.dream);
  if (items.length === 0) {
    return <p className="text-muted-foreground">Dream wrote nothing here.</p>;
  }
  return items.map((entry, index) => (
    <DreamWritten
      claims={entry.claims}
      // biome-ignore lint/suspicious/noArrayIndexKey: Dream can write the same kind twice, and the list never reorders
      key={`${entry.written.itemKind}-${index}`}
      written={entry.written}
    />
  ));
}

/** The judge's reasons, under what the setup wrote. */
function Findings({ item }: { item: ReportItem }) {
  const findings = itemFindings(item);
  if (findings.length === 0) {
    return null;
  }
  return (
    <div className="flex flex-col gap-3">
      <h3 className="text-muted-foreground text-sm">
        {coreFailureCount(item) > 0 ? "Why it failed" : "Also noticed"}
      </h3>
      {findings.map((finding) => (
        <div className="flex flex-col gap-1 break-words" key={finding.key}>
          {finding.label === undefined ? null : (
            <div className="font-semibold">{finding.label}</div>
          )}
          {finding.quotes.map((quote) => (
            <p className="text-muted-foreground" key={quote}>
              {quote}
            </p>
          ))}
          {finding.reason.length > 0 ? <p>{finding.reason}</p> : null}
        </div>
      ))}
    </div>
  );
}

/** One side, top to bottom: which setup, whether it passed, what it wrote, and why it failed. */
function Side({
  item,
  letter,
  other,
  report,
}: {
  item: ReportItem | undefined;
  letter: "A" | "B";
  other: SetupReport;
  report: SetupReport;
}) {
  const dream = item?.dream !== undefined;
  const name = sideName(report.setup, other.setup, dream);
  return (
    <section aria-label={letter} className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 items-center gap-2">
        <SideMark letter={letter} />
        {name === undefined ? null : (
          <span className="min-w-0 truncate font-semibold">{name}</span>
        )}
        {item === undefined ? null : (
          <>
            <Verdict item={item} />
            <Link
              aria-label={`Open ${letter} ${dream ? "on the Dream page" : "in the reader"}`}
              className="text-muted-foreground hover:text-foreground ml-auto flex-none underline underline-offset-4"
              href={
                dream
                  ? dreamViewHref(setupHref(report.sweepId, report.setupId), {
                      show: "all",
                      source: item.itemId,
                    })
                  : itemHref(report.sweepId, report.setupId, item)
              }
            >
              Open
            </Link>
          </>
        )}
      </div>
      {item === undefined ? (
        <p className="text-muted-foreground">This setup has no such item.</p>
      ) : (
        <>
          <Output item={item} />
          <Findings item={item} />
        </>
      )}
    </section>
  );
}

/** What both setups were given: the entry or chat Dream read, folded, or the person's first message. */
function Given({ item }: { item: ReportItem }) {
  if (item.dream !== undefined) {
    return (
      <Folded
        contentClassName="pt-2 pl-6"
        summary={`The ${item.dream.sourceKind === "chat" ? "chat" : "entry"} Dream read`}
      >
        <p className="font-serif text-base leading-[1.6] whitespace-pre-wrap">
          {item.dream.sourceText}
        </p>
      </Folded>
    );
  }
  const message = firstUserMessage(item);
  return message === undefined ? null : (
    <p className="font-serif text-base break-words">“{message}”</p>
  );
}

/**
 * One item opened: what both setups were given, then A and B side by side, each
 * with what it wrote and why it failed. With `training` a fixed or broke item
 * can be saved as a pair that prefers the side that passes.
 */
export function CompareItemDetail({
  a,
  b,
  outcome,
  pair,
  training,
}: {
  a: SetupReport;
  b: SetupReport;
  outcome: ItemOutcome;
  pair: ComparedItem;
  training?: CompareTraining;
}) {
  const given = pair.a ?? pair.b;
  const prefer = preferredSide(outcome);
  return (
    <div className="flex flex-col gap-4">
      {given === undefined ? null : <Given item={given} />}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(360px,100%),1fr))] items-start gap-8">
        <Side item={pair.a} letter="A" other={b} report={a} />
        <Side item={pair.b} letter="B" other={a} report={b} />
      </div>
      {training !== undefined && prefer !== undefined && pairable(pair) ? (
        <div>
          <SavePairButton
            itemId={pair.itemId}
            prefer={prefer}
            repeat={pair.repeat}
            saved={training.saved.includes(itemKey(pair))}
            training={training}
          />
        </div>
      ) : null}
    </div>
  );
}
