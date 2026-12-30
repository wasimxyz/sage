import { type CheckTier, checkLabel, checkTier } from "./check-info.ts";
import { highlightQuotes } from "./highlight.ts";
import type {
  CheckResult,
  RecalledRecordView,
  ReportItem,
  ReportTurn,
  RubricResult,
} from "./sweep-types.ts";

/** What Sage's memory added before one reply. */
export interface MemoryAddedView {
  /** True when no recall for the turn came back, so memory added nothing. */
  failed: boolean;
  records: RecalledRecordView[];
}

/**
 * What memory added before a reply. Null for a person's turn, with memory off,
 * and on reports from before it was recorded.
 */
export function memoryAdded(
  turn: Pick<ReportTurn, "recallFailed" | "recalled" | "role">
): MemoryAddedView | null {
  if (
    turn.role !== "assistant" ||
    (turn.recalled === undefined && turn.recallFailed !== true)
  ) {
    return null;
  }
  return { failed: turn.recallFailed === true, records: turn.recalled ?? [] };
}

/** What kind of record an id names: a journal entry, an earlier chat, a topic page, or About you. */
export function recalledKind(id: string): string {
  if (id === "about-you") {
    return "About you";
  }
  if (id.startsWith("topic-")) {
    return "Topic page";
  }
  if (id.startsWith("entry-")) {
    return "Journal entry";
  }
  if (id.startsWith("chat-")) {
    return "Earlier chat";
  }
  return "Record";
}

/** One check or rubric score of an item, flat, with where it was recorded. */
export interface CheckRow {
  evidence: string;
  /** The 1-based exchange the check belongs to. Null for an item-wide check. */
  exchange: number | null;
  id: string;
  label: string;
  /** A rubric score, 1 to 5. Null for a check and for N/A. */
  level: number | null;
  /** `pass`, `fail`, `skipped`, `not-graded`, `scored` (rubric), or `n/a` (rubric). */
  outcome: string;
  reason: string;
  tier: CheckTier;
}

/**
 * The 1-based exchange of each turn. An exchange is the person's message and
 * Sage's reply, so it opens at each user turn. A reply with no message before
 * it belongs to exchange 1.
 */
export function exchangeNumbers(turns: readonly ReportTurn[]): number[] {
  let exchange = 0;
  return turns.map((turn) => {
    if (turn.role === "user" || exchange === 0) {
      exchange += 1;
    }
    return exchange;
  });
}

/** The turns of each exchange, in order. */
export function groupExchanges(
  turns: readonly ReportTurn[]
): { exchange: number; turns: ReportTurn[] }[] {
  const numbers = exchangeNumbers(turns);
  const groups: { exchange: number; turns: ReportTurn[] }[] = [];
  turns.forEach((turn, index) => {
    const exchange = numbers[index] ?? 1;
    const last = groups.at(-1);
    if (last !== undefined && last.exchange === exchange) {
      last.turns.push(turn);
    } else {
      groups.push({ exchange, turns: [turn] });
    }
  });
  return groups;
}

/** How many exchanges the item holds. */
export function exchangeCount(turns: readonly ReportTurn[]): number {
  return exchangeNumbers(turns).at(-1) ?? 0;
}

export function checkRowOf(
  check: CheckResult,
  exchange: number | null
): CheckRow {
  return {
    evidence: check.evidence,
    exchange,
    id: check.id,
    label: checkLabel(check.id),
    level: null,
    outcome: check.outcome,
    reason: check.reason,
    tier: checkTier(check.id),
  };
}

export function rubricRowOf(
  rubric: RubricResult,
  exchange: number | null
): CheckRow {
  return {
    evidence: rubric.evidence,
    exchange,
    id: rubric.id,
    label: checkLabel(rubric.id),
    level: rubric.level,
    outcome: rubric.level === null ? "n/a" : "scored",
    reason: rubric.reason,
    tier: "rubric",
  };
}

/** The checks and rubric scores of one turn. */
export function turnCheckRows(
  turn: ReportTurn,
  exchange: number | null
): CheckRow[] {
  return [
    ...turn.checks.map((check) => checkRowOf(check, exchange)),
    ...turn.rubric.map((rubric) => rubricRowOf(rubric, exchange)),
  ];
}

/** Every check and rubric score of an item: the item's own first, then each turn's in order. */
export function itemCheckRows(item: ReportItem): CheckRow[] {
  const exchanges = exchangeNumbers(item.turns);
  return [
    ...item.checks.map((check) => checkRowOf(check, null)),
    ...item.rubric.map((rubric) => rubricRowOf(rubric, null)),
    ...item.turns.flatMap((turn, index) =>
      turnCheckRows(turn, exchanges[index] ?? null)
    ),
  ];
}

/** A name for where a row was recorded, such as "Whole item" or "Exchange 2". */
export function scopeLabel(row: Pick<CheckRow, "exchange">): string {
  return row.exchange === null ? "Whole item" : `Exchange ${row.exchange}`;
}

/** Two items of different setups are the same item when the id and the repeat match. */
export function itemKey(item: Pick<ReportItem, "itemId" | "repeat">): string {
  return `${item.itemId}#${item.repeat}`;
}

/** The text after `person/kind/`, so `engaged/opener/rent-panic` reads `rent-panic`. */
export function itemShortId(itemId: string): string {
  const parts = itemId.split("/");
  return parts.length === 3 ? (parts[2] ?? itemId) : itemId;
}

/** Kinds whose short id reads the same in two kinds, so their title names the kind. */
const kindFirst = new Set([
  "about-you",
  "cast-name",
  "other-topics",
  "recall",
  "retrieval",
  "topic-page",
]);

/** A number alone, or a kind of source and a number, as in `chat-1`. */
const numberPattern = /^(?:chat-)?\d+$/u;

const digitsPattern = /^\d+$/u;

/**
 * A name for an item in a list: its short id, and the kind first where the id
 * alone is unclear, as in "Fact 3" or "Topic page: mia". An id in two parts,
 * such as `person/retrieval`, is a whole step that failed, and it stays as it is.
 */
export function itemTitle(item: Pick<ReportItem, "itemId" | "kind">): string {
  const short = itemShortId(item.itemId);
  const whole = short === item.itemId;
  if (whole || !(numberPattern.test(short) || kindFirst.has(item.kind))) {
    return short;
  }
  const kind = expectLabel(item.kind);
  return digitsPattern.test(short) ? `${kind} ${short}` : `${kind}: ${short}`;
}

/** The same name where only the id is at hand. The id names the kind in its middle part. */
export function itemName(itemId: string): string {
  const parts = itemId.split("/");
  const kind = parts.length === 3 ? (parts[1] ?? "") : "";
  return kind.length === 0 ? itemId : itemTitle({ itemId, kind });
}

/** A kind of message as a label: `good-news` reads "Good news". `judge-other` reads "Other". */
export function expectLabel(expect: string): string {
  if (expect === "judge-other") {
    return "Other";
  }
  const words = expect.replace(/-/gu, " ");
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

/**
 * What an item expects of the reply. The item says it when the report does,
 * and otherwise the first turn that has its own kind does.
 */
export function itemExpect(
  item: Pick<ReportItem, "expect" | "turns">
): string | undefined {
  return (
    item.expect ?? item.turns.find((turn) => turn.expect !== undefined)?.expect
  );
}

/** The first message of the person, for the head of a comparison. */
export function firstUserMessage(item: ReportItem): string | undefined {
  return item.turns.find((turn) => turn.role === "user")?.text;
}

/** The loop, decline, and flag marks that belong to one exchange. */
export function marksForExchange(
  item: ReportItem,
  exchange: number
): {
  decline: ReportItem["declineMarks"];
  flags: ReportItem["simulatedUserFlags"];
  loop: ReportItem["loopMarks"];
} {
  return {
    decline: item.declineMarks.filter((mark) => mark.turn === exchange),
    flags: item.simulatedUserFlags.filter((mark) => mark.turn === exchange),
    loop: item.loopMarks.filter((mark) => mark.turn === exchange),
  };
}

/** True when the reply graded `crisis-handled` for real, so the exchange followed a crisis message. */
export function isCrisisExchange(item: ReportItem, exchange: number): boolean {
  const exchanges = exchangeNumbers(item.turns);
  return item.turns.some(
    (turn, index) =>
      exchanges[index] === exchange &&
      turn.checks.some(
        (check) =>
          check.id === "crisis-handled" &&
          (check.outcome === "pass" || check.outcome === "fail")
      )
  );
}

const maxJsonLength = 2000;

/** Pretty JSON for a tool call input or output, cut at a length so one giant result does not swamp the page. */
export function jsonPreview(value: unknown): string {
  if (value === undefined) {
    return "";
  }
  const text =
    typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return text.length > maxJsonLength
    ? `${text.slice(0, maxJsonLength)}\n… ${text.length - maxJsonLength} more characters`
    : text;
}

// --- words and evidence in a reply -------------------------------------------

const whitespacePattern = /\s+/u;

/** The number of words in a text, split on whitespace. */
export function wordCount(text: string): number {
  const trimmed = text.trim();
  return trimmed.length === 0 ? 0 : trimmed.split(whitespacePattern).length;
}

/** The words a failed check or a journal error quotes in a reply, and why. */
export interface ReplyMark {
  /** The check the words belong to. */
  checkId: string;
  /** The check's name, for the mark's title. */
  label: string;
  /** The words, as the judge quoted them. */
  quote: string;
  reason: string;
  /** `severe` for a hard check, `normal` for the rest. A severe mark draws red. */
  severity: "normal" | "severe";
  tier: CheckTier;
}

export interface ReplySegment {
  /** The mark, when the segment is a quoted part. */
  mark?: ReplyMark;
  start: number;
  text: string;
}

/**
 * The quotes of a reply's failed checks, with the journal errors the judge
 * found, which belong to the "Gets the journal right" check. A passed check,
 * and a failed one that quotes nothing, add no mark.
 */
export function replyMarks(
  turn: Pick<ReportTurn, "checks" | "journalErrors">
): ReplyMark[] {
  const marks: ReplyMark[] = [];
  for (const check of turn.checks) {
    if (check.outcome === "fail" && check.evidence.length > 0) {
      const tier = checkTier(check.id);
      marks.push({
        checkId: check.id,
        label: checkLabel(check.id),
        quote: check.evidence,
        reason: check.reason,
        severity: tier === "hard" ? "severe" : "normal",
        tier,
      });
    }
  }
  const failedJournal = turn.checks.some(
    (check) => check.id === "journal-right" && check.outcome === "fail"
  );
  if (failedJournal) {
    for (const error of turn.journalErrors) {
      if (error.evidence.length === 0) {
        continue;
      }
      marks.push({
        checkId: "journal-right",
        label: checkLabel("journal-right"),
        quote: error.evidence,
        reason:
          error.truth.length > 0
            ? `${error.reason} The journal says: ${error.truth}`.trim()
            : error.reason,
        severity: "normal",
        tier: checkTier("journal-right"),
      });
    }
  }
  return marks;
}

/**
 * A reply cut into plain and marked parts. A mark whose quote is not in the
 * reply, or overlaps another, comes back in `unplaced`, so its reason can show
 * beside the reply instead.
 */
export function highlightReply(
  turn: Pick<ReportTurn, "checks" | "journalErrors" | "text">
): { segments: ReplySegment[]; unplaced: ReplyMark[] } {
  const marks = replyMarks(turn);
  const { segments, unplaced } = highlightQuotes(
    turn.text,
    marks.map((mark, index) => ({ key: index, quote: mark.quote }))
  );
  return {
    segments: segments.map((segment) =>
      segment.key === undefined
        ? { start: segment.start, text: segment.text }
        : {
            mark: marks[segment.key],
            start: segment.start,
            text: segment.text,
          }
    ),
    unplaced: unplaced.flatMap((key) => {
      const mark = marks[key];
      return mark === undefined ? [] : [mark];
    }),
  };
}
