import Link from "next/link";
import {
  type CompareTraining,
  SavePairButton,
} from "@/components/compare-pair-controls";
import { GradeList } from "@/components/grade-list";
import { ReplyText } from "@/components/reply-text";
import { Card } from "@/components/ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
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
import { cn } from "@/lib/utils";

/** What one side did on an item, in a line: the hard and counted checks it failed, or that it failed none, and the search checks and slips. */
function SideStatus({ item }: { item: ReportItem }) {
  const checks = sideChecks(item);
  return (
    <>
      {checks.notGraded ? <span className="text-warn">Not graded</span> : null}
      {checks.core.length > 0 ? (
        <span className="text-fail">{checks.core.join(", ")}</span>
      ) : null}
      {checks.core.length === 0 && !checks.notGraded ? (
        <span className="text-pass">No hard or counted check failed</span>
      ) : null}
      {checks.other.length > 0 ? (
        <span className="text-muted-foreground font-medium">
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
      <p className="text-muted-foreground text-[13px]">
        This item holds no messages.
      </p>
    );
  }
  const exchanges = exchangeNumbers(turns);
  const body = (list: readonly (typeof turns)[number][], labelled: boolean) =>
    list.map((turn) => {
      if (turn.role === "user") {
        return (
          <p
            className="bg-muted rounded-lg px-3 py-2 font-serif text-[15px] whitespace-pre-wrap"
            key={turn.position}
          >
            {turn.text}
          </p>
        );
      }
      return (
        <div key={turn.position}>
          {labelled ? (
            <div className="text-faint mb-1 text-xs">
              Sage, exchange {exchanges[turn.position - 1] ?? 1}
            </div>
          ) : null}
          <ReplyText
            className="text-base leading-[1.55]"
            segments={highlightReply(turn).segments}
          />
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
    <Collapsible className="border-border rounded-lg border">
      <CollapsibleTrigger className="text-muted-foreground w-full px-3 py-2 text-left text-xs font-medium">
        Conversation, {exchangeCount(turns)} exchanges
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="border-border flex flex-col gap-3 border-t px-3 py-3">
          {body(turns, true)}
        </div>
      </CollapsibleContent>
    </Collapsible>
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
    <div
      className={cn(
        "border-line min-w-0 flex-[1_1_380px] px-4 py-3.5",
        letter === "B" && "sm:border-l"
      )}
    >
      <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-semibold">
        <span
          className={cn(
            "rounded-[5px] px-[7px] py-px",
            letter === "A" ? "bg-muted" : "bg-primary text-primary-foreground"
          )}
        >
          {letter}
        </span>
        {item === undefined ? (
          <span className="text-muted-foreground font-medium">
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

const linkClass =
  "hover:text-ring inline-flex h-9 items-center rounded-lg px-3 text-[13px] font-semibold underline-offset-4 hover:underline";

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
    <Card className="mx-[22px] mb-3 gap-0 overflow-hidden py-0">
      <div className="bg-sidebar border-border flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b px-4 py-3">
        <span className="text-[13px]">
          <b className="font-semibold">{pair.itemId.split("/").at(-1)}</b>
          <span className="text-faint">
            {"  "}
            {pair.person}, {pair.kind}
          </span>
        </span>
        {message === undefined ? null : (
          <span className="text-subtle-foreground min-w-0 font-serif text-[15px] break-words">
            “{message}”
          </span>
        )}
      </div>
      <div className="flex flex-wrap">
        <Side item={pair.a} letter="A" />
        <Side item={pair.b} letter="B" />
      </div>
      <div className="border-line flex flex-wrap items-center gap-x-3 gap-y-1 border-t px-4 py-2.5">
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
          <Link
            className={linkClass}
            href={itemHref(a.sweepId, a.setupId, pair.a)}
          >
            Open A in the reader
          </Link>
        )}
        {pair.b === undefined ? null : (
          <Link
            className={linkClass}
            href={itemHref(b.sweepId, b.setupId, pair.b)}
          >
            Open B in the reader
          </Link>
        )}
      </div>
    </Card>
  );
}
