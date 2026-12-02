import { Chip } from "@/components/chip";
import { TickIcon } from "@/components/hard-check-icons";
import { InfoTip } from "@/components/info-tip";
import { ReasonTip } from "@/components/reason-tip";
import { TierBadge } from "@/components/tier-badge";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import type { CheckRow } from "@/lib/reports/item-view.ts";
import { scopeLabel } from "@/lib/reports/item-view.ts";
import {
  cardTone,
  type GradeCard,
  gradeView,
} from "@/lib/reports/reader-view.ts";
import type { JournalErrorView } from "@/lib/reports/sweep-types.ts";
import { cn } from "@/lib/utils";

const cardBorder = {
  fail: "border-fail-line",
  search: "border-tier-search/30",
  slip: "border-border",
} as const;

/** One failed check: its tier and name, the judge's reason, and the words it quotes. */
function Card({ card, showScope }: { card: GradeCard; showScope: boolean }) {
  const notGraded = card.outcome === "not-graded";
  const quotes = [
    ...(card.evidence.length > 0 ? [`“${card.evidence}”`] : []),
    ...card.notes,
  ];
  return (
    <div
      className={cn(
        "rounded-[10px] border px-3.5 py-3",
        notGraded ? "border-warn-line" : cardBorder[cardTone(card.tier)]
      )}
    >
      <div className="flex flex-wrap items-center gap-2 text-[14px] font-semibold">
        <TierBadge tier={card.tier} />
        {card.label}
        {notGraded ? <Chip tone="warn">Not graded</Chip> : null}
        {showScope ? (
          <span className="text-faint text-xs font-normal">
            {scopeLabel(card)}
          </span>
        ) : null}
      </div>
      {card.reason.length > 0 ? (
        <p className="text-subtle-foreground mt-1.5 text-[13px]">
          {card.reason}
        </p>
      ) : null}
      {quotes.length > 0 ? (
        <div className="bg-row-hover text-muted-foreground mt-2 flex flex-col gap-1 rounded-md px-2.5 py-2 text-xs">
          {quotes.map((quote) => (
            <p className="break-words" key={quote}>
              {quote}
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Dots({ level }: { level: number }) {
  return (
    <span aria-label={`${level} of 5`} className="flex gap-1" role="img">
      {[1, 2, 3, 4, 5].map((step) => (
        <span
          className={cn(
            "block h-2 w-[18px] rounded-[2px]",
            step > level && "bg-muted",
            step <= level && level <= 2 && "bg-highlight-line",
            step <= level && level > 2 && "bg-muted-foreground"
          )}
          key={step}
        />
      ))}
    </span>
  );
}

/** One rubric score as five bars. The judge's reason shows on hover and focus. */
function RubricRow({ row }: { row: CheckRow }) {
  return (
    <ReasonTip
      className="block"
      reason={row.reason.length > 0 ? row.reason : ""}
    >
      <span className="grid h-[26px] grid-cols-[minmax(0,1fr)_108px_22px] items-center gap-2.5 px-1 text-[13px]">
        <span className="truncate">{row.label}</span>
        {row.level === null ? (
          <span className="text-faint text-xs">Not scored</span>
        ) : (
          <Dots level={row.level} />
        )}
        <span className="text-right font-semibold tabular-nums">
          {row.level === null ? "N/A" : row.level}
        </span>
      </span>
    </ReasonTip>
  );
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** The fold that holds the checks that passed or were skipped. */
function PassedFold({
  passed,
  showScope,
  skipped,
}: {
  passed: readonly CheckRow[];
  showScope: boolean;
  skipped: readonly CheckRow[];
}) {
  if (passed.length + skipped.length === 0) {
    return null;
  }
  const parts: string[] = [];
  if (passed.length > 0) {
    parts.push(`${plural(passed.length, "check")} passed`);
  }
  if (skipped.length > 0) {
    parts.push(
      passed.length === 0
        ? `${plural(skipped.length, "check")} skipped`
        : `${skipped.length} skipped`
    );
  }
  return (
    <Collapsible className="group">
      <CollapsibleTrigger className="bg-pass-soft text-pass flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-[13px] font-semibold">
        <TickIcon size={14} strokeWidth={2.6} />
        {parts.join(", ")}
        <span className="text-muted-foreground ml-auto font-medium">
          <span className="group-data-[open]:hidden">Show</span>
          <span className="hidden group-data-[open]:inline">Hide</span>
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul className="mt-2.5 flex flex-col gap-2.5 text-[13px]">
          {[...passed, ...skipped].map((row, index) => (
            <li
              className="flex flex-col gap-1"
              // The same check can repeat in one exchange, and the list never reorders.
              // biome-ignore lint/suspicious/noArrayIndexKey: position is the only identity a repeated check has
              key={`${row.id}-${row.exchange ?? "item"}-${index}`}
            >
              <div className="flex flex-wrap items-center gap-2 font-medium">
                <TierBadge tier={row.tier} />
                {row.label}
                {row.outcome === "skipped" ? (
                  <span className="text-faint text-xs font-normal">
                    Skipped
                  </span>
                ) : null}
                {showScope ? (
                  <span className="text-faint text-xs font-normal">
                    {scopeLabel(row)}
                  </span>
                ) : null}
              </div>
              {row.reason.length > 0 ? (
                <p className="text-muted-foreground">{row.reason}</p>
              ) : null}
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * The grades of an item or a reply: the failed checks as cards, the checks the
 * judge could not grade, the rubric scores as bars, and a fold for the checks
 * that passed. `journalErrors` are the judge's findings about the journal, shown
 * under the "Gets the journal right" card.
 */
export function GradeList({
  journalErrors = [],
  rows,
  rubricTitle = "Rubric, 1 to 5",
  showRubric = true,
  showScope = false,
}: {
  journalErrors?: readonly JournalErrorView[];
  rows: readonly CheckRow[];
  /** The heading over the rubric scores. */
  rubricTitle?: string;
  /** Leave the rubric scores out, for a place with no room for them. */
  showRubric?: boolean;
  /** Name the exchange each check belongs to. */
  showScope?: boolean;
}) {
  const view = gradeView(rows, journalErrors);
  if (!showRubric) {
    view.rubric = [];
  }
  const recorded =
    view.failed.length +
    view.notGraded.length +
    view.passed.length +
    view.skipped.length;
  return (
    <div className="flex flex-col gap-3">
      {view.failed.length > 0 ? (
        <div className="text-fail-strong text-xs font-semibold">
          {view.failed.length} failed
        </div>
      ) : null}
      {view.failed.length === 0 && recorded > 0 ? (
        <div className="text-pass text-xs font-semibold">No check failed</div>
      ) : null}
      {view.failed.map((card, index) => (
        <Card
          card={card}
          // biome-ignore lint/suspicious/noArrayIndexKey: the same check can fail on several exchanges, and the list never reorders
          key={`${card.id}-${card.exchange ?? "item"}-${index}`}
          showScope={showScope}
        />
      ))}
      {view.notGraded.map((card, index) => (
        <Card
          card={card}
          // biome-ignore lint/suspicious/noArrayIndexKey: the same check can repeat, and the list never reorders
          key={`${card.id}-${card.exchange ?? "item"}-${index}`}
          showScope={showScope}
        />
      ))}
      {view.rubric.length > 0 ? (
        <div>
          <div className="text-muted-foreground mt-1.5 mb-1 flex items-center text-xs font-semibold">
            <h3>{rubricTitle}</h3>
            <InfoTip label="About the rubric">
              The judge's score for each part of the reply. Hover a row for the
              judge's reason.
            </InfoTip>
          </div>
          <div className="flex flex-col gap-0.5">
            {view.rubric.map((row, index) => (
              <RubricRow
                // biome-ignore lint/suspicious/noArrayIndexKey: the same score can repeat on several exchanges, and the list never reorders
                key={`${row.id}-${row.exchange ?? "item"}-${index}`}
                row={row}
              />
            ))}
          </div>
        </div>
      ) : null}
      <PassedFold
        passed={view.passed}
        showScope={showScope}
        skipped={view.skipped}
      />
      {recorded + view.rubric.length === 0 ? (
        <p className="text-muted-foreground text-[13px]">
          No check or score is recorded here.
        </p>
      ) : null}
    </div>
  );
}
