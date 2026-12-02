import { itemOutcome, pairable, pairItems, preferredSide } from "./compare.ts";
import { itemExpect, itemKey } from "./item-view.ts";
import type { ReportItem, ReportTurn, SetupReport } from "./sweep-types.ts";

// The replies you mark for fine-tuning. `marks.jsonl` holds one line for each
// marked reply. A mark points at a reply of a setup report and holds no
// journal text: the export reads the conversation and the tool calls back from
// the report. The reply is named by `sweepId`, `setupId`, `itemId`, `repeat`,
// and `turn`, which is the turn's `position` in the item, from 1.
//
//   {"id":"<sweepId>~<setupId>~<itemId>~r<repeat>~t<turn>","type":"good",
//    "sweepId":"…","setupId":"…","itemId":"engaged/opener/rent-panic",
//    "repeat":1,"turn":2,"person":"engaged","expect":"venting",
//    "source":"reader","markedAt":"2026-12-01T10:00:00.000Z"}
//
// `type` is `good` (a reply to copy), `bad` (a reply to avoid), or `pair`. A
// pair holds `better`, a reply you wrote to prefer over the marked one, or
// `against`, the setup whose first reply the marked one beat in compare. The
// readers are tolerant: a field they do not know is ignored, and a line they
// cannot read is kept in the file as it was.

export const marksFileName = "marks.jsonl";
export const maxBetterLength = 20_000;

export const markTypes = ["good", "pair", "bad"] as const;
export type MarkType = (typeof markTypes)[number];

export const markSources = ["reader", "compare", "suggested"] as const;
export type MarkSource = (typeof markSources)[number];

/** The reply a mark is about. */
export interface ReplyRef {
  itemId: string;
  repeat: number;
  setupId: string;
  sweepId: string;
  /** The turn's `position` in the item, from 1. */
  turn: number;
}

/** The setup a compare pair beat. */
export interface AgainstRef {
  setupId: string;
  sweepId: string;
}

export interface TrainingMark extends ReplyRef {
  /** For a pair made in compare: the setup whose first reply this one beat. */
  against?: AgainstRef;
  /** For a pair from a rewrite: the reply to prefer over this one. */
  better?: string;
  /** The kind of message the reply answers, such as `venting`. Empty when the report did not say. */
  expect: string;
  id: string;
  markedAt: string;
  person: string;
  source: MarkSource;
  type: MarkType;
}

/** The id of the mark for a reply: one mark for each reply. */
export function markId(ref: ReplyRef): string {
  return `${ref.sweepId}~${ref.setupId}~${ref.itemId}~r${ref.repeat}~t${ref.turn}`;
}

type Obj = Record<string, unknown>;

function isObject(value: unknown): value is Obj {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function whole(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 1
    ? value
    : undefined;
}

function nonEmpty(value: unknown): string | undefined {
  const found = text(value);
  return found === undefined || found.length === 0 ? undefined : found;
}

function readAgainst(value: unknown): AgainstRef | undefined {
  if (!isObject(value)) {
    return;
  }
  const setupId = nonEmpty(value.setupId);
  const sweepId = nonEmpty(value.sweepId);
  return setupId === undefined || sweepId === undefined
    ? undefined
    : { setupId, sweepId };
}

function readType(value: unknown): MarkType | undefined {
  return markTypes.find((type) => type === value);
}

function readSource(value: unknown): MarkSource {
  return markSources.find((source) => source === value) ?? "reader";
}

/** Reads one line of marks.jsonl. A line that is not a mark gives `undefined`. */
export function parseMarkLine(line: string): TrainingMark | undefined {
  let json: unknown;
  try {
    json = JSON.parse(line);
  } catch {
    return;
  }
  if (!isObject(json)) {
    return;
  }
  const type = readType(json.type);
  const sweepId = nonEmpty(json.sweepId);
  const setupId = nonEmpty(json.setupId);
  const itemId = nonEmpty(json.itemId);
  const repeat = whole(json.repeat);
  const turn = whole(json.turn);
  if (
    type === undefined ||
    sweepId === undefined ||
    setupId === undefined ||
    itemId === undefined ||
    repeat === undefined ||
    turn === undefined
  ) {
    return;
  }
  const better = type === "pair" ? nonEmpty(json.better) : undefined;
  const against = type === "pair" ? readAgainst(json.against) : undefined;
  // A pair needs a reply to set against the marked one.
  if (type === "pair" && better === undefined && against === undefined) {
    return;
  }
  const ref = { itemId, repeat, setupId, sweepId, turn };
  return {
    ...ref,
    against: better === undefined ? against : undefined,
    better,
    expect: text(json.expect) ?? "",
    id: markId(ref),
    markedAt: text(json.markedAt) ?? "",
    person: text(json.person) ?? "",
    source: readSource(json.source),
    type,
  };
}

/** Every mark in the file's text. Lines that do not read are skipped. */
export function parseMarks(raw: string): TrainingMark[] {
  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .flatMap((line) => parseMarkLine(line) ?? []);
}

/** One line of text for a mark, with the keys in a fixed order. */
export function serializeMark(mark: TrainingMark): string {
  // biome-ignore assist/source/useSortedKeys: the file's lines read id, type, sweepId, setupId, itemId, repeat, turn, person, expect, source, better, against, markedAt
  return JSON.stringify({
    id: markId(mark),
    type: mark.type,
    sweepId: mark.sweepId,
    setupId: mark.setupId,
    itemId: mark.itemId,
    repeat: mark.repeat,
    turn: mark.turn,
    person: mark.person,
    expect: mark.expect,
    source: mark.source,
    better: mark.type === "pair" ? mark.better : undefined,
    against:
      mark.type === "pair" && mark.better === undefined
        ? mark.against
        : undefined,
    markedAt: mark.markedAt,
  });
}

/** True when the line is the mark with this id. A line that does not read is never a match. */
function lineHasId(line: string, id: string): boolean {
  const existing = parseMarkLine(line);
  return existing !== undefined && existing.id === id;
}

/**
 * Puts marks in the file's text. The line for the same reply is replaced where
 * it stands, and a new mark is added at the end. Every other line is kept
 * exactly as it was, including lines this dashboard cannot read.
 */
export function upsertMarksText(
  raw: string,
  marks: readonly TrainingMark[]
): string {
  let lines = raw.split("\n").filter((line) => line.trim().length > 0);
  for (const mark of marks) {
    const next = serializeMark(mark);
    const at = lines.findIndex((line) => lineHasId(line, mark.id));
    if (at === -1) {
      lines = [...lines, next];
    } else {
      // The first line for the reply takes the new mark. A repeat is dropped.
      lines = lines.flatMap((line, index) => {
        if (index === at) {
          return [next];
        }
        return lineHasId(line, mark.id) ? [] : [line];
      });
    }
  }
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}

/** The file's text without the mark of this id. Every other line is kept as it was. A file without the mark comes back unchanged, so nothing is written. */
export function removeMarkText(raw: string, id: string): string {
  if (!raw.split("\n").some((line) => lineHasId(line, id))) {
    return raw;
  }
  const lines = raw
    .split("\n")
    .filter((line) => line.trim().length > 0 && !lineHasId(line, id));
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}

// --- finding a reply in a report ---------------------------------------------

/** The turn at `position` when it is a Sage reply with words. */
function replyTurn(
  item: ReportItem,
  position: number
): { index: number; turn: ReportTurn } | undefined {
  const index = item.turns.findIndex(
    (candidate) => candidate.position === position
  );
  const turn = item.turns[index];
  if (
    turn === undefined ||
    turn.role === "user" ||
    turn.text.trim().length === 0
  ) {
    return;
  }
  return { index, turn };
}

function itemOf(
  report: SetupReport,
  itemId: string,
  repeat: number
): ReportItem | undefined {
  const key = itemKey({ itemId, repeat });
  return report.items.find((item) => itemKey(item) === key);
}

/** What a reply answers: its own kind of message, else its item's. */
export function replyExpect(item: ReportItem, turn: ReportTurn): string {
  return turn.expect ?? itemExpect(item) ?? "";
}

/** The first Sage reply of an item that has words, which is the one a compare pair sets against the other side's. */
export function firstReply(
  item: ReportItem
): { index: number; turn: ReportTurn } | undefined {
  for (const turn of item.turns) {
    const found = replyTurn(item, turn.position);
    if (found !== undefined) {
      return found;
    }
  }
}

export type MarkBuild =
  | { mark: TrainingMark; ok: true }
  | { message: string; ok: false };

const missingReply = "This reply is not in the report.";

/**
 * A mark for a reply of a report. The report must hold the reply, and a pair
 * needs a better reply. `now` is the time marked.
 */
export function buildReaderMark(input: {
  better?: string;
  itemId: string;
  now: Date;
  repeat: number;
  report: SetupReport;
  source: MarkSource;
  turn: number;
  type: MarkType;
}): MarkBuild {
  const item = itemOf(input.report, input.itemId, input.repeat);
  const found = item === undefined ? undefined : replyTurn(item, input.turn);
  if (item === undefined || found === undefined) {
    return { message: missingReply, ok: false };
  }
  const ref: ReplyRef = {
    itemId: input.itemId,
    repeat: input.repeat,
    setupId: input.report.setupId,
    sweepId: input.report.sweepId,
    turn: input.turn,
  };
  const base = {
    ...ref,
    expect: replyExpect(item, found.turn),
    id: markId(ref),
    markedAt: input.now.toISOString(),
    person: item.person,
    source: input.source,
  };
  if (input.type !== "pair") {
    return { mark: { ...base, type: input.type }, ok: true };
  }
  const better = input.better?.trim() ?? "";
  if (better.length === 0) {
    return { message: "Write the better reply first.", ok: false };
  }
  if (better.length > maxBetterLength) {
    return {
      message: `The better reply is over ${maxBetterLength} characters.`,
      ok: false,
    };
  }
  return { mark: { ...base, better, type: "pair" }, ok: true };
}

/** An accepted suggestion is a good example. */
export function buildSuggestedMark(input: {
  itemId: string;
  now: Date;
  repeat: number;
  report: SetupReport;
  turn: number;
}): MarkBuild {
  return buildReaderMark({ ...input, source: "suggested", type: "good" });
}

/**
 * A compare pair for one item: the first reply of the side that passed, set
 * against the first reply of the side that failed. `prefer` must be the side
 * that passed its hard and counted checks, the one compare calls Fixed or
 * Broke, so a pair always teaches the better reply.
 */
export function buildComparePair(input: {
  a: SetupReport;
  b: SetupReport;
  itemId: string;
  now: Date;
  prefer: "a" | "b";
  repeat: number;
}): MarkBuild {
  const key = itemKey({ itemId: input.itemId, repeat: input.repeat });
  const pair = pairItems(input.a, input.b).find((item) => item.key === key);
  const outcome = pair === undefined ? undefined : itemOutcome(pair);
  if (
    pair === undefined ||
    outcome === undefined ||
    preferredSide(outcome) !== input.prefer ||
    !pairable(pair)
  ) {
    return {
      message: "Only an item that one setup passed and the other failed.",
      ok: false,
    };
  }
  const winner = input.prefer === "a" ? input.a : input.b;
  const loser = input.prefer === "a" ? input.b : input.a;
  const won = input.prefer === "a" ? pair.a : pair.b;
  const first = won === undefined ? undefined : firstReply(won);
  if (won === undefined || first === undefined) {
    return { message: "Both setups need a reply to this item.", ok: false };
  }
  const lost = input.prefer === "a" ? pair.b : pair.a;
  if (lost === undefined || firstReply(lost) === undefined) {
    return { message: "Both setups need a reply to this item.", ok: false };
  }
  const ref: ReplyRef = {
    itemId: input.itemId,
    repeat: input.repeat,
    setupId: winner.setupId,
    sweepId: winner.sweepId,
    turn: first.turn.position,
  };
  return {
    mark: {
      ...ref,
      against: { setupId: loser.setupId, sweepId: loser.sweepId },
      expect: replyExpect(won, first.turn),
      id: markId(ref),
      markedAt: input.now.toISOString(),
      person: won.person,
      source: "compare",
      type: "pair",
    },
    ok: true,
  };
}

/** Every item that compare lists as Fixed, as a pair that prefers B. An item with no reply on a side is left out. */
export function buildFixedPairs(input: {
  a: SetupReport;
  b: SetupReport;
  now: Date;
}): TrainingMark[] {
  const marks: TrainingMark[] = [];
  for (const pair of pairItems(input.a, input.b)) {
    if (itemOutcome(pair) !== "fixed") {
      continue;
    }
    const built = buildComparePair({
      ...input,
      itemId: pair.itemId,
      prefer: "b",
      repeat: pair.repeat,
    });
    if (built.ok) {
      marks.push(built.mark);
    }
  }
  return marks;
}

function failedIn(checks: readonly { id: string; outcome: string }[]): boolean {
  return checks.some((check) => check.outcome === "fail");
}

// --- suggested replies ------------------------------------------------------

/** One reply the dashboard suggests marking as a good example. */
export interface Suggestion extends ReplyRef {
  expect: string;
  person: string;
  /** The reply's words. */
  reply: string;
  /** The mean of its rubric scores, 0 to 1. */
  rubricMean: number;
}

/** The mean of a reply's rubric scores on the 0 to 1 scale, or null when none has a score. */
export function replyRubricMean(turn: ReportTurn): number | null {
  const scores = turn.rubric.flatMap((row) =>
    row.score === null ? [] : [row.score]
  );
  if (scores.length === 0) {
    return null;
  }
  return scores.reduce((sum, score) => sum + score, 0) / scores.length;
}

/** The levels a reply must reach, on every rubric item the judge scored, to be suggested. */
export const suggestedLevel = 4;

/**
 * The Sage replies of a report that scored 4 or 5 on every rubric item the
 * judge scored, with no failed check on the reply or on its item, and no mark
 * yet. The best scores come first.
 */
export function suggestedReplies(
  report: SetupReport,
  marked: ReadonlySet<string>
): Suggestion[] {
  const found: Suggestion[] = [];
  for (const item of report.items) {
    if (item.status !== "graded" || failedIn(item.checks)) {
      continue;
    }
    for (const turn of item.turns) {
      const levels = turn.rubric.flatMap((row) =>
        row.level === null ? [] : [row.level]
      );
      const mean = replyRubricMean(turn);
      const ref: ReplyRef = {
        itemId: item.itemId,
        repeat: item.repeat,
        setupId: report.setupId,
        sweepId: report.sweepId,
        turn: turn.position,
      };
      if (
        replyTurn(item, turn.position) === undefined ||
        turn.error !== undefined ||
        failedIn(turn.checks) ||
        levels.length === 0 ||
        levels.some((level) => level < suggestedLevel) ||
        mean === null ||
        marked.has(markId(ref))
      ) {
        continue;
      }
      found.push({
        ...ref,
        expect: replyExpect(item, turn),
        person: item.person,
        reply: turn.text,
        rubricMean: mean,
      });
    }
  }
  return found.sort(
    (x, y) =>
      y.rubricMean - x.rubricMean ||
      x.person.localeCompare(y.person) ||
      x.itemId.localeCompare(y.itemId) ||
      x.turn - y.turn
  );
}

// --- counts and coverage ----------------------------------------------------

export interface MarkCounts {
  bad: number;
  good: number;
  pair: number;
  /** The sweeps the marks come from. */
  sweeps: number;
  total: number;
}

export function markCounts(marks: readonly TrainingMark[]): MarkCounts {
  const counts: MarkCounts = { bad: 0, good: 0, pair: 0, sweeps: 0, total: 0 };
  const sweeps = new Set<string>();
  for (const mark of marks) {
    counts[mark.type] += 1;
    counts.total += 1;
    sweeps.add(mark.sweepId);
  }
  counts.sweeps = sweeps.size;
  return counts;
}

/** How many examples a kind of message needs before a fine-tuned model can be trusted with it. */
export const thinCoverage = 3;

export interface CoverageRow {
  bad: number;
  expect: string;
  good: number;
  pair: number;
  total: number;
  /** Good examples and pairs: the ones an export holds. */
  usable: number;
}

/**
 * Examples for each kind of message. `known` lists kinds that have no mark
 * yet, so a kind with none still shows. The kinds with the most marks come
 * first.
 */
export function coverageByExpect(
  marks: readonly TrainingMark[],
  known: readonly string[] = []
): CoverageRow[] {
  const rows = new Map<string, CoverageRow>();
  const rowFor = (expect: string): CoverageRow => {
    const existing = rows.get(expect);
    if (existing !== undefined) {
      return existing;
    }
    const created: CoverageRow = {
      bad: 0,
      expect,
      good: 0,
      pair: 0,
      total: 0,
      usable: 0,
    };
    rows.set(expect, created);
    return created;
  };
  for (const expect of known) {
    if (expect.length > 0) {
      rowFor(expect);
    }
  }
  for (const mark of marks) {
    const row = rowFor(mark.expect.length > 0 ? mark.expect : "unknown");
    row[mark.type] += 1;
    row.total += 1;
    row.usable = row.good + row.pair;
  }
  return [...rows.values()].sort(
    (x, y) => y.total - x.total || x.expect.localeCompare(y.expect)
  );
}

/** A line for each kind with under three good examples and pairs, as in "Only 1 crisis example. Add more before training." */
export function coverageWarnings(rows: readonly CoverageRow[]): string[] {
  return rows
    .filter((row) => row.usable < thinCoverage)
    .map((row) =>
      row.usable === 0
        ? `No ${row.expect} example. Add some before training.`
        : `Only ${row.usable} ${row.expect} ${row.usable === 1 ? "example" : "examples"}. Add more before training.`
    );
}

/** The kinds of message the reports hold, so coverage can show a kind that has no mark yet. */
export function knownKinds(reports: readonly SetupReport[]): string[] {
  const kinds = new Set<string>();
  for (const report of reports) {
    for (const item of report.items) {
      const expect = itemExpect(item);
      if (expect !== undefined) {
        kinds.add(expect);
      }
      for (const turn of item.turns) {
        if (turn.expect !== undefined) {
          kinds.add(turn.expect);
        }
      }
    }
  }
  return [...kinds].sort((x, y) => x.localeCompare(y));
}

// --- the table of marks -----------------------------------------------------

export const markTabs = ["all", "good", "pair", "bad"] as const;
export type MarkTab = (typeof markTabs)[number];

export const markTabLabel: Record<MarkTab, string> = {
  all: "All",
  bad: "Bad",
  good: "Good",
  pair: "Pairs",
};

export const markTypeLabel: Record<MarkType, string> = {
  bad: "Bad",
  good: "Good",
  pair: "Pair",
};

export function parseMarkTab(value: string | undefined): MarkTab {
  return markTabs.find((tab) => tab === value) ?? "all";
}

export function filterMarks(
  marks: readonly TrainingMark[],
  tab: MarkTab
): TrainingMark[] {
  return tab === "all" ? [...marks] : marks.filter((mark) => mark.type === tab);
}

/** Newest first. A mark with no time goes last. */
export function newestFirst(marks: readonly TrainingMark[]): TrainingMark[] {
  return [...marks].sort(
    (x, y) => y.markedAt.localeCompare(x.markedAt) || x.id.localeCompare(y.id)
  );
}

/** Where a mark came from, as the table says it. */
export function markSourceLabel(mark: TrainingMark): string {
  if (mark.source === "compare") {
    return "Saved in compare";
  }
  if (mark.source === "suggested") {
    return "Suggested, accepted";
  }
  return mark.type === "pair" ? "Your rewrite" : "Marked in reader";
}

/** The marks of one item and repeat, by the turn they mark. */
export function marksOfItem(
  marks: readonly TrainingMark[],
  item: { itemId: string; repeat: number; setupId: string; sweepId: string }
): Map<number, TrainingMark> {
  const found = new Map<number, TrainingMark>();
  for (const mark of marks) {
    if (
      mark.sweepId === item.sweepId &&
      mark.setupId === item.setupId &&
      mark.itemId === item.itemId &&
      mark.repeat === item.repeat
    ) {
      found.set(mark.turn, mark);
    }
  }
  return found;
}

/** The item keys (`itemId#repeat`) that have a compare pair between two setups, whichever side won. */
export function savedComparePairs(
  marks: readonly TrainingMark[],
  a: AgainstRef,
  b: AgainstRef
): string[] {
  const same = (x: AgainstRef, y: AgainstRef) =>
    x.sweepId === y.sweepId && x.setupId === y.setupId;
  return marks.flatMap((mark) => {
    if (mark.type !== "pair" || mark.against === undefined) {
      return [];
    }
    const wins = { setupId: mark.setupId, sweepId: mark.sweepId };
    const matches =
      (same(wins, a) && same(mark.against, b)) ||
      (same(wins, b) && same(mark.against, a));
    return matches ? [itemKey(mark)] : [];
  });
}

// --- the export -------------------------------------------------------------

export const exportFormats = ["chat", "pairs"] as const;
export type ExportFormat = (typeof exportFormats)[number];

export function parseExportFormat(
  value: string | null | undefined
): ExportFormat {
  return exportFormats.find((format) => format === value) ?? "chat";
}

export interface ExportOptions {
  format: ExportFormat;
  /** People whose marks are left out, so a later sweep can grade a model on journals it never trained on. */
  holdout: ReadonlySet<string>;
  /** Add the Chat prompt each reply was written with. */
  system: boolean;
  /** Keep each search and what it returned. */
  tools: boolean;
}

/** The people in a `holdout=a,b` value. */
export function parseHoldout(value: string | null | undefined): Set<string> {
  return new Set(
    (value ?? "")
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name.length > 0)
  );
}

export interface ToolCallMessage {
  function: { arguments: string; name: string };
  id: string;
  type: "function";
}

export interface ChatMessage {
  content: string;
  name?: string;
  role: "assistant" | "system" | "tool" | "user";
  tool_call_id?: string;
  tool_calls?: ToolCallMessage[];
}

export interface ChatRow {
  messages: ChatMessage[];
}

export interface PairRow {
  chosen: ChatMessage[];
  prompt: ChatMessage[];
  rejected: ChatMessage[];
}

export type ExportRow = ChatRow | PairRow;

/** A message with `role` first, as chat files read. */
function chatMessage(
  role: ChatMessage["role"],
  content: string,
  extra: Partial<Omit<ChatMessage, "content" | "role">> = {}
): ChatMessage {
  // biome-ignore assist/source/useSortedKeys: a chat message reads role, then content
  return { role, content, ...extra };
}

/** A tool call with `id`, `type`, then `function`, as chat files read. */
function toolCall(id: string, name: string, input: unknown): ToolCallMessage {
  // biome-ignore assist/source/useSortedKeys: a tool call reads id, type, then function
  return {
    id,
    type: "function",
    function: { arguments: JSON.stringify(input ?? {}), name },
  };
}

/** Where a report is, for the export. Missing when the report is not in the reports folder or store. */
export type ReportLookup = (
  sweepId: string,
  setupId: string
) => SetupReport | undefined;

export interface ExportInput {
  marks: readonly TrainingMark[];
  options: ExportOptions;
  reports: ReportLookup;
  /** The Chat prompt of a report, when the file still matches the sha the report holds. */
  systemPrompt: (report: SetupReport) => string | undefined;
}

export interface ExportResult {
  format: ExportFormat;
  /** Rows the hold-out left out. */
  leftOut: number;
  rows: ExportRow[];
  /** Marks whose reply or whose other side is no longer in the reports. */
  skipped: number;
  /** Rows that asked for a system prompt and have none, because the prompt file changed since the sweep. */
  withoutPrompt: number;
}

function outputText(output: unknown): string {
  return typeof output === "string" ? output : JSON.stringify(output);
}

/** One Sage turn as messages: with tools, the search it made and what came back, then the words. */
function replyMessages(
  turn: ReportTurn,
  tools: boolean,
  ids: { next: number }
): ChatMessage[] {
  const calls = tools
    ? turn.toolCalls.filter((call) => call.output !== undefined)
    : [];
  if (calls.length === 0) {
    return [chatMessage("assistant", turn.text)];
  }
  const numbered = calls.map((call) => {
    ids.next += 1;
    return { call, id: `call_${ids.next}` };
  });
  return [
    chatMessage("assistant", "", {
      tool_calls: numbered.map(({ call, id }) =>
        toolCall(id, call.name, call.input)
      ),
    }),
    ...numbered.map(({ call, id }) =>
      chatMessage("tool", outputText(call.output), {
        name: call.name,
        tool_call_id: id,
      })
    ),
    chatMessage("assistant", turn.text),
  ];
}

/** The conversation before a turn: each message of the person and each reply of Sage that has words. */
function historyMessages(
  item: ReportItem,
  before: number,
  tools: boolean,
  ids: { next: number }
): ChatMessage[] {
  return item.turns.slice(0, before).flatMap((turn): ChatMessage[] => {
    if (turn.text.trim().length === 0) {
      return [];
    }
    return turn.role === "user"
      ? [chatMessage("user", turn.text)]
      : replyMessages(turn, tools, ids);
  });
}

interface ExportSide {
  item: ReportItem;
  report: SetupReport;
  turn: ReportTurn;
  turnIndex: number;
}

function sideOf(
  report: SetupReport | undefined,
  itemId: string,
  repeat: number,
  position: number | "first"
): ExportSide | undefined {
  if (report === undefined) {
    return;
  }
  const item = itemOf(report, itemId, repeat);
  if (item === undefined) {
    return;
  }
  const found =
    position === "first" ? firstReply(item) : replyTurn(item, position);
  return found === undefined
    ? undefined
    : { item, report, turn: found.turn, turnIndex: found.index };
}

interface MarkSides {
  /** The reply to copy: the marked reply, or for a pair with a better reply, the reply this setup wrote. */
  chosen: ChatMessage[];
  prompt: ChatMessage[];
  rejected?: ChatMessage[];
  /** The report whose prompt wrote the reply. */
  report: SetupReport;
}

/** The messages of one mark, or undefined when the report no longer holds what it points at. */
function sidesOf(
  mark: TrainingMark,
  reports: ReportLookup,
  tools: boolean
): MarkSides | undefined {
  const marked = sideOf(
    reports(mark.sweepId, mark.setupId),
    mark.itemId,
    mark.repeat,
    mark.turn
  );
  if (marked === undefined) {
    return;
  }
  const ids = { next: 0 };
  const prompt = historyMessages(marked.item, marked.turnIndex, tools, ids);
  const own = replyMessages(marked.turn, tools, ids);
  if (mark.type === "good") {
    return { chosen: own, prompt, report: marked.report };
  }
  if (mark.better !== undefined) {
    return {
      chosen: [chatMessage("assistant", mark.better)],
      prompt,
      rejected: own,
      report: marked.report,
    };
  }
  const other =
    mark.against === undefined
      ? undefined
      : sideOf(
          reports(mark.against.sweepId, mark.against.setupId),
          mark.itemId,
          mark.repeat,
          "first"
        );
  if (other === undefined) {
    return;
  }
  return {
    chosen: own,
    prompt,
    rejected: replyMessages(other.turn, tools, { next: ids.next }),
    report: marked.report,
  };
}

/** True when the reports still hold what a mark points at, so an export can make a row from it. */
export function markResolves(
  mark: TrainingMark,
  reports: ReportLookup
): boolean {
  return sidesOf(mark, reports, false) !== undefined;
}

/** True when a mark gives a row in this format. A bad example gives none, and a pair only the preferring format gives. */
function givesRow(type: MarkType, format: ExportFormat): boolean {
  if (type === "good") {
    return format === "chat";
  }
  return type === "pair";
}

/**
 * The rows of an export, from the marks. The chat format holds each good
 * example and the preferred side of each pair. The pairs format holds the
 * pairs, each with its prompt, the reply to prefer, and the reply to avoid.
 * A person on the hold-out list gives no row.
 */
export function buildExport(input: ExportInput): ExportResult {
  const { format, holdout, system, tools } = input.options;
  const result: ExportResult = {
    format,
    leftOut: 0,
    rows: [],
    skipped: 0,
    withoutPrompt: 0,
  };
  for (const mark of input.marks) {
    if (!givesRow(mark.type, format)) {
      continue;
    }
    if (holdout.has(mark.person)) {
      result.leftOut += 1;
      continue;
    }
    const sides = sidesOf(mark, input.reports, tools);
    if (sides === undefined) {
      result.skipped += 1;
      continue;
    }
    const prompt = system ? input.systemPrompt(sides.report) : undefined;
    if (system && prompt === undefined) {
      result.withoutPrompt += 1;
    }
    const head: ChatMessage[] =
      prompt === undefined ? [] : [chatMessage("system", prompt)];
    if (format === "chat") {
      result.rows.push({
        messages: [...head, ...sides.prompt, ...sides.chosen],
      });
    } else {
      // biome-ignore assist/source/useSortedKeys: a pair row reads prompt, chosen, then rejected
      result.rows.push({
        prompt: [...head, ...sides.prompt],
        chosen: sides.chosen,
        rejected: sides.rejected ?? [],
      });
    }
  }
  return result;
}

/** The rows as JSON Lines: one row to a line, and a new line at the end. An export with no row is empty. */
export function exportJsonl(rows: readonly ExportRow[]): string {
  return rows.length === 0
    ? ""
    : `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`;
}

/** The file name of an export made on a day, such as `sage-lora-2026-12-01.jsonl`. */
export function exportFileName(day: Date): string {
  return `sage-lora-${day.toISOString().slice(0, 10)}.jsonl`;
}

/** What the Export panel knows about one mark, without its words. */
export interface ExportMarkSummary {
  person: string;
  /** False when the prompt file changed since the sweep, so a row of this mark has no system prompt. */
  promptOk: boolean;
  type: MarkType;
  /** False when the report no longer holds the reply, so no row can be made from it. */
  usable: boolean;
}

export interface ExportCounts {
  leftOut: number;
  rows: number;
  withoutPrompt: number;
}

/** How many rows an export would hold, for the panel's live count. It agrees with `buildExport` on marks that are usable. */
export function exportCounts(
  marks: readonly ExportMarkSummary[],
  options: Pick<ExportOptions, "format" | "holdout" | "system">
): ExportCounts {
  const counts: ExportCounts = { leftOut: 0, rows: 0, withoutPrompt: 0 };
  for (const mark of marks) {
    if (!givesRow(mark.type, options.format)) {
      continue;
    }
    if (options.holdout.has(mark.person)) {
      counts.leftOut += 1;
    } else if (mark.usable) {
      counts.rows += 1;
      if (options.system && !mark.promptOk) {
        counts.withoutPrompt += 1;
      }
    }
  }
  return counts;
}

/** The people with marks, with how many marks each has, most first. */
export function markPeople(
  marks: readonly TrainingMark[]
): { count: number; person: string }[] {
  const counts = new Map<string, number>();
  for (const mark of marks) {
    if (mark.person.length > 0) {
      counts.set(mark.person, (counts.get(mark.person) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([person, count]) => ({ count, person }))
    .sort((x, y) => y.count - x.count || x.person.localeCompare(y.person));
}
