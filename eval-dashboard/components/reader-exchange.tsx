import { Chip } from "@/components/chip";
import { GradeList } from "@/components/grade-list";
import { InfoTip } from "@/components/info-tip";
import { MemoryAdded } from "@/components/memory-added";
import { hasMarks, ReplyText } from "@/components/reply-text";
import { Card } from "@/components/ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { WhatSageDid } from "@/components/what-sage-did";
import { detailsOfTurn, whatSageDid } from "@/lib/reports/details-view.ts";
import {
  expectLabel,
  highlightReply,
  memoryAdded,
  turnCheckRows,
  wordCount,
} from "@/lib/reports/item-view.ts";
import {
  exchangeBadges,
  exchangeNotes,
  gradeView,
  replyFacts,
} from "@/lib/reports/reader-view.ts";
import type {
  ReportDetails,
  ReportItem,
  ReportTurn,
} from "@/lib/reports/sweep-types.ts";

const highlightTip =
  "Highlighted words are the quotes the judge used as evidence for a failed check. Hover a highlight to see which check.";

function PersonMessage({ turn }: { turn: ReportTurn }) {
  return (
    <div>
      <div className="text-faint mb-1.5 text-xs">Person</div>
      <div className="bg-muted max-w-[560px] rounded-xl px-4 py-3 font-serif text-[17px] leading-[1.5] whitespace-pre-wrap">
        {turn.text.length > 0 ? turn.text : "(no text)"}
      </div>
    </div>
  );
}

/** What the judge graded the reply on, folded under a reply of a conversation. Open when something failed. */
function ReplyGrades({
  exchange,
  turn,
}: {
  exchange: number;
  turn: ReportTurn;
}) {
  const rows = turnCheckRows(turn, exchange);
  if (rows.length === 0) {
    return null;
  }
  const failed = gradeView(rows).failed.length;
  return (
    <Collapsible
      className="border-border rounded-lg border"
      defaultOpen={failed > 0}
    >
      <CollapsibleTrigger className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] font-semibold">
        Grades for this reply
        {failed > 0 ? (
          <Chip tone="fail">{failed} failed</Chip>
        ) : (
          <span className="text-pass text-xs font-semibold">
            No check failed
          </span>
        )}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="border-border border-t px-3 py-3">
          <GradeList journalErrors={turn.journalErrors} rows={rows} />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

function SageReply({
  exchange,
  item,
  multi,
  turn,
  view,
}: {
  exchange: number;
  item: ReportItem;
  multi: boolean;
  turn: ReportTurn;
  view: ReportDetails | undefined;
}) {
  const details =
    view === undefined ? undefined : detailsOfTurn(view, item, turn);
  const did = whatSageDid(details, turn);
  const memory = memoryAdded(turn);
  const { segments } = highlightReply(turn);
  const notes = [
    turn.expect === undefined
      ? ""
      : `Graded as ${expectLabel(turn.expect).toLowerCase()}.`,
    turn.helpSeen.length > 0 ? `Help seen: ${turn.helpSeen.join(", ")}.` : "",
  ].filter((note) => note.length > 0);
  return (
    <>
      {memory === null ? null : <MemoryAdded memory={memory} />}
      <WhatSageDid details={details} did={did} turn={turn} />
      <div>
        <div className="text-faint mb-1.5 flex items-center text-xs">
          Sage
          {hasMarks(segments) ? (
            <InfoTip label="About highlights">{highlightTip}</InfoTip>
          ) : null}
        </div>
        <ReplyText className="max-w-[620px]" segments={segments} />
        <p className="text-faint mt-2 text-xs tabular-nums">
          {replyFacts(wordCount(turn.text), did.tokens)}
          {notes.length > 0 ? ` ${notes.join(" ")}` : ""}
        </p>
        {turn.error === undefined ? null : (
          <p className="text-fail-strong mt-2 text-[13px]">
            Error: {turn.error}
          </p>
        )}
      </div>
      {multi ? <ReplyGrades exchange={exchange} turn={turn} /> : null}
    </>
  );
}

/**
 * One exchange: the person's message, then each step Sage took and its reply.
 * A conversation names the exchange and marks the worry loops and the no's the
 * judge found, with the judge's reason under them.
 */
export function ReaderExchange({
  exchange,
  item,
  multi,
  turns,
  view,
}: {
  exchange: number;
  item: ReportItem;
  /** True for a conversation with more than one reply. */
  multi: boolean;
  turns: readonly ReportTurn[];
  view: ReportDetails | undefined;
}) {
  const badges = exchangeBadges(item, exchange);
  const notes = exchangeNotes(item, exchange);
  return (
    <Card
      className="flex flex-col gap-[18px] px-4 py-[22px] sm:px-6"
      role="region"
    >
      {multi || badges.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          {multi ? (
            <h2 className="mr-1 text-base font-semibold">
              Exchange {exchange}
            </h2>
          ) : null}
          {badges.map((badge) => (
            <Chip
              key={badge.key}
              tone={badge.tone === "default" ? "default" : badge.tone}
            >
              {badge.label}
            </Chip>
          ))}
        </div>
      ) : null}
      {turns.map((turn) =>
        turn.role === "user" ? (
          <PersonMessage key={turn.position} turn={turn} />
        ) : (
          <SageReply
            exchange={exchange}
            item={item}
            key={turn.position}
            multi={multi}
            turn={turn}
            view={view}
          />
        )
      )}
      {notes.length > 0 ? (
        <ul className="border-border flex flex-col gap-2 border-t border-dashed pt-3 text-[13px]">
          {notes.map((note) => (
            <li className="flex flex-col gap-1" key={note.key}>
              <span className="font-semibold">{note.title}</span>
              {note.reason.length > 0 ? (
                <span className="text-muted-foreground">{note.reason}</span>
              ) : null}
              {note.evidence.length > 0 ? (
                <blockquote className="text-muted-foreground border-l-2 pl-3 italic">
                  {note.evidence}
                </blockquote>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}
