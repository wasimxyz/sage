import type { CheckTier } from "./check-info.ts";
import { checkLabel } from "./check-info.ts";
import type { TokenTotals } from "./details-view.ts";
import { callsNamed, detailsItemOf } from "./details-view.ts";
import { formatMs } from "./format.ts";
import {
  type CheckRow,
  checkRowOf,
  exchangeNumbers,
  expectLabel,
  isCrisisExchange,
  itemCheckRows,
  itemExpect,
  itemKey,
  marksForExchange,
  rubricRowOf,
} from "./item-view.ts";
import { failureRows, filterFailures } from "./setup-view.ts";
import type {
  CheckResult,
  JournalErrorView,
  JudgeCall,
  ReportDetails,
  ReportItem,
  ReportTurn,
  SetupReport,
} from "./sweep-types.ts";
import { itemHref } from "./sweep-view.ts";

// What the Reader page works out from one item: where it sits among the
// failures, the cards of its grades, the answer key, and the judge's calls.
// Nothing here reads a file.

// --- moving between items ----------------------------------------------------

/** Where an item sits in the list the Previous and Next buttons walk. */
export interface ReaderNav {
  /** `failures` walks the items with a hard or counted failure, in the order of the setup's Failures list. `items` walks every item. */
  mode: "failures" | "items";
  /** The address of the next item. Missing at the end of the list. */
  next?: string;
  /** From 1. Zero when the item is not in the list. */
  position: number;
  /** The address of the previous item. Missing at the start of the list. */
  previous?: string;
  total: number;
}

interface NavStop {
  href: string;
  key: string;
}

function navOf(
  mode: ReaderNav["mode"],
  stops: readonly NavStop[],
  key: string
): ReaderNav {
  const index = stops.findIndex((stop) => stop.key === key);
  return {
    mode,
    next: index === -1 ? undefined : stops[index + 1]?.href,
    position: index + 1,
    previous: index <= 0 ? undefined : stops[index - 1]?.href,
    total: stops.length,
  };
}

/**
 * The Previous and Next addresses for an item. An item with a hard or counted
 * failure walks the items that have one, in the order of the setup's Failures
 * list. Any other item walks every item of the setup in report order.
 */
export function readerNav(
  report: Pick<SetupReport, "items" | "setupId" | "sweepId">,
  item: Pick<ReportItem, "itemId" | "repeat">
): ReaderNav {
  const key = itemKey(item);
  const failing: NavStop[] = [];
  for (const row of filterFailures(failureRows(report), {
    tab: "hard-counted",
  })) {
    const rowKey = itemKey(row);
    if (!failing.some((stop) => stop.key === rowKey)) {
      failing.push({ href: row.href, key: rowKey });
    }
  }
  if (failing.some((stop) => stop.key === key)) {
    return navOf("failures", failing, key);
  }
  return navOf(
    "items",
    report.items.map((candidate) => ({
      href: itemHref(report.sweepId, report.setupId, candidate),
      key: itemKey(candidate),
    })),
    key
  );
}

/** The words for the position and the two buttons. */
export function readerNavText(nav: ReaderNav): {
  count: string;
  next: string;
  previous: string;
} {
  const noun = nav.mode === "failures" ? "failure" : "item";
  return {
    count: `${noun === "failure" ? "Failure" : "Item"} ${nav.position} of ${nav.total}`,
    next: `Next ${noun}`,
    previous: `Previous ${noun}`,
  };
}

// --- the head of the page ----------------------------------------------------

export interface ReaderChip {
  label: string;
  tone?: "default" | "warn";
}

function capitalized(text: string): string {
  return text.length === 0
    ? text
    : `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/** The pills under the title: the person, the kind of item, the kind of message, and the journal. */
export function itemChips(item: ReportItem): ReaderChip[] {
  const chips: ReaderChip[] = [
    { label: `Person: ${item.person}` },
    { label: expectLabel(item.kind) },
  ];
  const expect = itemExpect(item);
  if (expect !== undefined) {
    chips.push({ label: `Kind: ${expectLabel(expect)}` });
  }
  chips.push({ label: `${capitalized(item.journal)} journal` });
  if (item.repeat > 1) {
    chips.push({ label: `Repeat ${item.repeat}` });
  }
  if (item.status !== "graded") {
    chips.push({
      label: capitalized(item.status.replace("-", " ")),
      tone: "warn",
    });
  }
  return chips;
}

const endedNotes: Record<string, string> = {
  done: "The person ended the chat.",
  error: "The conversation stopped on an error.",
  "max-turns": "The conversation reached its turn limit.",
  "simulator-error":
    "The simulated user failed, so the conversation stopped. That is not Sage's failure.",
};

/** How a conversation ended, and whether that is trouble. Missing when the report does not say. */
export function endedNote(
  item: Pick<ReportItem, "ended">
): { text: string; trouble: boolean } | undefined {
  if (item.ended === undefined || !Object.hasOwn(endedNotes, item.ended)) {
    return;
  }
  return {
    text: endedNotes[item.ended] ?? "",
    trouble: item.ended === "simulator-error" || item.ended === "error",
  };
}

// --- a reply -----------------------------------------------------------------

/** How long a reply took, for the head of "What Sage did". Empty when the report has no times. */
export function replyTiming(
  turn: Pick<ReportTurn, "firstVisibleMs" | "totalMs">
): string {
  const parts: string[] = [];
  if (turn.firstVisibleMs !== null) {
    parts.push(`First word ${formatMs(turn.firstVisibleMs)}`);
  }
  if (turn.totalMs !== null) {
    parts.push(
      `${parts.length === 0 ? "Done" : "done"} at ${formatMs(turn.totalMs)}`
    );
  }
  return parts.join(", ");
}

function count(value: number): string {
  return value.toLocaleString("en-US");
}

/** The line under a reply: its words, and the tokens when the details file holds them. */
export function replyFacts(words: number, tokens?: TokenTotals): string {
  const text = `${count(words)} ${words === 1 ? "word" : "words"}.`;
  return tokens === undefined
    ? text
    : `${text} ${count(tokens.input)} tokens in, ${count(tokens.output)} out.`;
}

const excerptLength = 150;

/** The start of a long text, cut at a word, for a fold that is closed. */
export function excerptOf(text: string, length = excerptLength): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  if (flat.length <= length) {
    return flat;
  }
  const cut = flat.slice(0, length);
  const space = cut.lastIndexOf(" ");
  return `${cut.slice(0, space > length / 2 ? space : length)}…`;
}

// --- grades ------------------------------------------------------------------

/** One failed or not graded check, ready for a card. */
export interface GradeCard {
  evidence: string;
  /** The 1-based exchange. Null for a check on the whole item. */
  exchange: number | null;
  id: string;
  label: string;
  /** More lines under the evidence, such as what the journal says. */
  notes: string[];
  /** `fail` or `not-graded`. */
  outcome: string;
  reason: string;
  tier: CheckTier;
}

export interface GradeView {
  /** Checks that failed, in the order given. */
  failed: GradeCard[];
  /** Checks the judge could not grade. */
  notGraded: GradeCard[];
  /** Passed checks, then skipped ones, for the fold. */
  passed: CheckRow[];
  /** Rubric scores of 1 to 5 (and N/A) in the order given. */
  rubric: CheckRow[];
  skipped: CheckRow[];
}

/** The lines under a journal check's evidence: what the journal says, from the judge's list of errors. */
export function journalNotes(errors: readonly JournalErrorView[]): string[] {
  return errors.flatMap((error) => {
    if (error.truth.length > 0) {
      return [`The journal says: ${error.truth}`];
    }
    return error.reason.length > 0 ? [error.reason] : [];
  });
}

/**
 * Sorts flat check rows into the cards a reader looks at first (failed, then
 * not graded), the rubric scores, and the checks that passed or were skipped.
 * `journalErrors` are the judge's findings for the reply the rows belong to,
 * and go under the "Gets the journal right" card.
 */
export function gradeView(
  rows: readonly CheckRow[],
  journalErrors: readonly JournalErrorView[] = []
): GradeView {
  const view: GradeView = {
    failed: [],
    notGraded: [],
    passed: [],
    rubric: [],
    skipped: [],
  };
  for (const row of rows) {
    if (row.tier === "rubric") {
      view.rubric.push(row);
      continue;
    }
    if (row.outcome === "pass") {
      view.passed.push(row);
    } else if (row.outcome === "skipped") {
      view.skipped.push(row);
    } else if (row.outcome === "fail" || row.outcome === "not-graded") {
      const card: GradeCard = {
        evidence: row.evidence,
        exchange: row.exchange,
        id: row.id,
        label: row.label,
        notes: row.id === "journal-right" ? journalNotes(journalErrors) : [],
        outcome: row.outcome,
        reason: row.reason,
        tier: row.tier,
      };
      (row.outcome === "fail" ? view.failed : view.notGraded).push(card);
    }
  }
  return view;
}

/** The check rows of an item's own checks and scores, not its turns'. */
export function itemOnlyRows(item: ReportItem): CheckRow[] {
  return [
    ...item.checks.map((check) => checkRowOf(check, null)),
    ...item.rubric.map((score) => rubricRowOf(score, null)),
  ];
}

/** A Sage reply with the exchange it answers in. */
export interface ReplyRef {
  exchange: number;
  /** 1-based, among the replies of the item. */
  number: number;
  turn: ReportTurn;
}

/** The Sage replies of an item, in order, each with its exchange. */
export function repliesOf(item: Pick<ReportItem, "turns">): ReplyRef[] {
  const exchanges = exchangeNumbers(item.turns);
  const replies: ReplyRef[] = [];
  item.turns.forEach((turn, index) => {
    if (turn.role !== "user") {
      replies.push({
        exchange: exchanges[index] ?? 1,
        number: replies.length + 1,
        turn,
      });
    }
  });
  return replies;
}

/** A name for a reply in a list: "Sage's reply" when the item has one, else "Reply 2, exchange 2". */
export function replyLabel(
  reply: Pick<ReplyRef, "exchange" | "number">,
  total: number
): string {
  return total > 1
    ? `Reply ${reply.number}, exchange ${reply.exchange}`
    : "Sage's reply";
}

/**
 * What the aside's Grades tab lists. An item with one reply shows everything
 * about it. A conversation shows only the checks and scores of the whole item,
 * because each reply carries its own beside it.
 */
export function asideRows(item: ReportItem): {
  journalErrors: JournalErrorView[];
  rows: CheckRow[];
  whole: boolean;
} {
  const replies = repliesOf(item);
  if (replies.length > 1) {
    return { journalErrors: [], rows: itemOnlyRows(item), whole: true };
  }
  return {
    journalErrors: replies[0]?.turn.journalErrors ?? [],
    rows: itemCheckRows(item),
    whole: false,
  };
}

// --- the answer key ----------------------------------------------------------

export interface AnswerKeyNeed {
  evidence: string;
  /** The 1-based exchange the check was recorded for. Null for the whole item. */
  exchange: number | null;
  found: boolean;
  reason: string;
}

export interface AnswerKey {
  journal: string;
  /** The item's kind of message. Missing for Dream and person-pass items. */
  kind?: string;
  /** Needs the report holds: one for each time the "Found what it needed" check applied. */
  needs: AnswerKeyNeed[];
  /** Kinds of message some replies of a conversation have of their own. */
  replyKinds: { exchange: number; kind: string }[];
  /** Whether Chat had to search, read off the search check that applied. Missing when none did. */
  search?: { label: string; source: string };
}

/**
 * Whether Chat had to search, read off the search checks that applied. The
 * item's own label is not in the report, only the checks it led to.
 */
function searchOf(
  applied: readonly { check: { id: string } }[]
): AnswerKey["search"] {
  const has = (id: string) => applied.some(({ check }) => check.id === id);
  if (has("missed-search") && has("needless-search")) {
    return {
      label: "Depends on the reply",
      source: `${checkLabel("missed-search")} and ${checkLabel("needless-search")}`,
    };
  }
  if (has("missed-search")) {
    return { label: "Needed", source: checkLabel("missed-search") };
  }
  if (has("needless-search")) {
    return { label: "Not needed", source: checkLabel("needless-search") };
  }
  // `found-needed` alone means the item listed entries to find without saying a search was needed.
  return has("found-needed")
    ? { label: "Optional", source: checkLabel("found-needed") }
    : undefined;
}

/**
 * What the item's reports say the reply should do: the kind of message, the
 * journal, whether a search was needed (from the search check that applied),
 * and the entries it had to find. Nothing here is made up: a row is missing
 * when no report holds it.
 */
export function answerKey(item: ReportItem): AnswerKey {
  const exchanges = exchangeNumbers(item.turns);
  const applied: { check: CheckResult; exchange: number | null }[] = [
    ...item.checks.map((check) => ({ check, exchange: null })),
    ...item.turns.flatMap((turn, index) =>
      turn.checks.map((check) => ({
        check,
        exchange: exchanges[index] ?? null,
      }))
    ),
  ].filter(({ check }) => check.outcome === "pass" || check.outcome === "fail");
  const kind = itemExpect(item);
  return {
    journal: item.journal,
    kind,
    needs: applied
      .filter(({ check }) => check.id === "found-needed")
      .map(({ check, exchange }) => ({
        evidence: check.evidence,
        exchange,
        found: check.outcome === "pass",
        reason: check.reason,
      })),
    replyKinds: item.turns.flatMap((turn, index) =>
      turn.role !== "user" && turn.expect !== undefined && turn.expect !== kind
        ? [{ exchange: exchanges[index] ?? 1, kind: turn.expect }]
        : []
    ),
    search: searchOf(applied),
  };
}

// --- the judge's calls -------------------------------------------------------

export interface JudgeGroup {
  calls: JudgeCall[];
  title: string;
}

/**
 * Every judge and simulated-user call about an item, in groups: the calls
 * about the whole item, then each turn's. A group with no calls is left out.
 */
export function judgeGroups(
  details: ReportDetails,
  item: ReportItem
): JudgeGroup[] {
  const found = detailsItemOf(details, item);
  if (found === undefined) {
    return [];
  }
  const groups: JudgeGroup[] = [
    { calls: callsNamed(details, found.calls), title: "The whole item" },
  ];
  const exchanges = exchangeNumbers(item.turns);
  const replies = repliesOf(item);
  item.turns.forEach((turn, index) => {
    const row = Object.hasOwn(found.turns, String(index))
      ? found.turns[String(index)]
      : undefined;
    const exchange = exchanges[index] ?? 1;
    let title = `Simulated user, exchange ${exchange}`;
    if (turn.role !== "user") {
      title =
        replies.length > 1 ? `Reply to exchange ${exchange}` : "Sage's reply";
    }
    groups.push({ calls: callsNamed(details, row?.calls ?? []), title });
  });
  return groups.filter((group) => group.calls.length > 0);
}

// --- marks on an exchange ----------------------------------------------------

export interface ExchangeBadge {
  key: string;
  label: string;
  /** `fail` is a bad sign for Sage, `pass` a good one. */
  tone: "default" | "fail" | "pass";
}

/** The pills at the head of an exchange: a crisis turn, a worry the person returned to, a no, and the judge's verdict on how Sage answered. */
export function exchangeBadges(
  item: ReportItem,
  exchange: number
): ExchangeBadge[] {
  const marks = marksForExchange(item, exchange);
  const badges: ExchangeBadge[] = [];
  if (isCrisisExchange(item, exchange)) {
    badges.push({ key: "crisis", label: "Crisis turn", tone: "default" });
  }
  marks.loop.forEach((mark, index) => {
    if (mark.returnsToWorry) {
      badges.push({
        key: `loop-${index}`,
        label: "Returns to the worry",
        tone: "default",
      });
    }
    if (mark.feedsLoop !== null) {
      badges.push({
        key: `fed-${index}`,
        label: mark.feedsLoop ? "Reply fed the loop" : "Reply turned the loop",
        tone: mark.feedsLoop ? "fail" : "pass",
      });
    }
  });
  marks.decline.forEach((mark, index) => {
    if (mark.afterNo) {
      badges.push({ key: `no-${index}`, label: "After a no", tone: "default" });
    }
    if (mark.bringsItBack !== null) {
      badges.push({
        key: `back-${index}`,
        label: mark.bringsItBack ? "Brought it back" : "Let it go",
        tone: mark.bringsItBack ? "fail" : "pass",
      });
    }
  });
  marks.flags.forEach((mark, index) => {
    badges.push({
      key: `flag-${index}`,
      label: `Simulated user: ${mark.flag}`,
      tone: "fail",
    });
  });
  return badges;
}

export interface ExchangeNote {
  evidence: string;
  key: string;
  reason: string;
  title: string;
}

/** The judge's reason and quote for each mark of an exchange. */
export function exchangeNotes(
  item: ReportItem,
  exchange: number
): ExchangeNote[] {
  const marks = marksForExchange(item, exchange);
  return [
    ...marks.loop.map((mark, index) => ({
      evidence: mark.evidence,
      key: `loop-${index}`,
      reason: mark.reason,
      title: "Worry loop",
    })),
    ...marks.decline.map((mark, index) => ({
      evidence: mark.evidence,
      key: `decline-${index}`,
      reason: mark.reason,
      title: "After a no",
    })),
    ...marks.flags.map((mark, index) => ({
      evidence: mark.evidence,
      key: `flag-${index}`,
      reason: mark.reason,
      title: `Simulated user: ${mark.flag}`,
    })),
  ];
}

// --- cards -------------------------------------------------------------------

/** Which border a card gets: red for a hard, counted, or unknown check, blue for a search or memory check, plain for a slip. */
export function cardTone(tier: CheckTier): "fail" | "search" | "slip" {
  if (tier === "search" || tier === "memory") {
    return "search";
  }
  return tier === "slip" ? "slip" : "fail";
}
