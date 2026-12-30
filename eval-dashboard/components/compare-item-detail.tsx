import Link from "next/link";
import {
  type CompareTraining,
  SavePairButton,
} from "@/components/compare-pair-controls";
import { Folded } from "@/components/folded";
import { GradeList } from "@/components/grade-list";
import { ReplyText } from "@/components/reply-text";
import { SideMark } from "@/components/side-mark";
import { Button } from "@/components/ui/button";
import {
  type ComparedItem,
  type ItemOutcome,
  pairable,
  preferredSide,
  sideChecks,
} from "@/lib/reports/compare.ts";
import {
  exchangeCount,
  exchangeNumbers,
  firstUserMessage,
  highlightReply,
  itemCheckRows,
  itemKey,
} from "@/lib/reports/item-view.ts";
import type { ReportItem, SetupReport } from "@/lib/reports/sweep-types.ts";
import { itemHref } from "@/lib/reports/sweep-view.ts";

/** What one side did on an item, in a line: the must-pass and counted checks it failed, or that it failed none, and the search checks and slips. */
function SideStatus({ item }: { item: ReportItem }) {
  const checks = sideChecks(item);
  return (
    <>
      {checks.notGraded ? <span className="text-warn">Not graded</span> : null}
      {checks.core.length > 0 ? <span>{checks.core.join(", ")}</span> : null}
      {checks.core.length === 0 && !checks.notGraded ? (
        <span>No must-pass or counted check failed</span>
      ) : null}
      {checks.other.length > 0 ? (
        <span className="text-muted-foreground font-normal">
          Slips and search: {checks.other.join(", ")}
        </span>
      ) : null}
    </>
  );
}

/** The replies of one side. One exchange shows the reply, and a longer conversation shows all of it, folded. */
function Replies({ item }: { item: ReportItem }) {
  const { turns } = item;
  if (turns.length === 0) {
    return (
      <p className="text-muted-foreground">This item holds no messages.</p>
    );
  }
  const exchanges = exchangeNumbers(turns);
  const body = (list: readonly (typeof turns)[number][], labelled: boolean) =>
    list.map((turn) => {
      if (turn.role === "user") {
        return (
          <p
            className="bg-muted rounded-lg px-3 py-2 font-serif text-lg whitespace-pre-wrap"
            key={turn.position}
          >
            {turn.text}
          </p>
        );
      }
      return (
        <div className="flex flex-col gap-1" key={turn.position}>
          {labelled ? (
            <div className="text-muted-foreground text-xs">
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

function Side({
  item,
  letter,
}: {
  item: ReportItem | undefined;
  letter: "A" | "B";
}) {
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 font-semibold">
        <SideMark letter={letter} />
        {item === undefined ? (
          <span className="text-muted-foreground font-normal">
            This setup has no such item.
          </span>
        ) : (
          <SideStatus item={item} />
        )}
      </div>
      {item === undefined ? null : (
        <div className="flex flex-col gap-3">
          <Replies item={item} />
          <GradeList rows={itemCheckRows(item)} showRubric={false} showScope />
        </div>
      )}
    </div>
  );
}

/**
 * One item opened: the person's message, then A's and B's replies side by side
 * with the checks each failed, and links into the reader. With `training` a
 * fixed or broke item can be saved as a pair that prefers the side that passes.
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
  const source = pair.a ?? pair.b;
  const message = source === undefined ? undefined : firstUserMessage(source);
  const prefer = preferredSide(outcome);
  return (
    <div className="border-line flex flex-col gap-4 rounded-lg border p-4">
      <p className="text-muted-foreground">
        {pair.person}, {pair.kind}
        {message === undefined ? "" : ": "}
        {message === undefined ? null : (
          <span className="text-foreground font-serif text-lg break-words">
            “{message}”
          </span>
        )}
      </p>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(360px,100%),1fr))] gap-6">
        <Side item={pair.a} letter="A" />
        <Side item={pair.b} letter="B" />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {training !== undefined && prefer !== undefined && pairable(pair) ? (
          <SavePairButton
            itemId={pair.itemId}
            prefer={prefer}
            repeat={pair.repeat}
            saved={training.saved.includes(itemKey(pair))}
            training={training}
          />
        ) : null}
        {pair.a === undefined ? null : (
          <ReaderLink
            href={itemHref(a.sweepId, a.setupId, pair.a)}
            letter="A"
          />
        )}
        {pair.b === undefined ? null : (
          <ReaderLink
            href={itemHref(b.sweepId, b.setupId, pair.b)}
            letter="B"
          />
        )}
      </div>
    </div>
  );
}

function ReaderLink({ href, letter }: { href: string; letter: "A" | "B" }) {
  return (
    <Button
      nativeButton={false}
      render={<Link href={href} />}
      variant="outline"
    >
      Open {letter} in the reader
    </Button>
  );
}
