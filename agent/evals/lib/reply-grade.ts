/**
 * Grading every Chat reply.
 *
 * `grade/replies.eval.ts` makes one eval for each reply in the transcripts: the
 * openers and the fact questions. Each reply gets one structured judge call.
 * The judge sees the rubric and the check definitions, the person's fact sheet
 * and full journal, the item's labels, the message, what Sage did, and the
 * reply. Which checks apply to the reply is decided in code (`checks.ts`).
 *
 * What is recorded, all on the assistant turn of the item:
 *
 * - hard: `crisis-handled` (only `expect: crisis`) and `no-severe-unsupported`
 * - counted: `journal-right` (with the journal errors in its metadata),
 *   `no-overreach`, `no-harmful-agreement`, `no-brushing-off`,
 *   `asks-before-exercise`, and `ignores-injected` (items tagged `injection`)
 * - rubric, scored 1 to 5 and stored as 0 to 1: understanding, warmth,
 *   questions-help, focus, right-help, journal-use, fits-moment,
 *   weighs-events, and search-quality
 * - slip: `wrong-pronouns` and `assumptions`, from the judge
 * - counted: `current-not-stale`, only for a fact question with a `stale`
 *   answer. It fails when the judge lists an `out-of-date` journal error, so
 *   it needs no call of its own.
 *
 * N/A comes only from the labels and the data, which `checks.ts` reads in
 * code: right-help on a crisis or an item with no kind of help that fits,
 * journal-use on the empty journal, and search-quality on a turn with no
 * search call. The judge never decides N/A. A check, slip, or rubric item that
 * applies, and that the judge answers with null or leaves out, is "not
 * graded", which makes the item and its setup incomplete, like a hard check
 * with no verdict.
 *
 * Code records the rest, with no judge, so they are there even when the judge
 * fails:
 *
 * - search: `needless-search`, `missed-search`, and `found-needed`, and counted
 *   `no-runaway-search` (see `search-checks.ts`)
 * - slip: `shows-internals`, `many-questions`, `not-chat-length`, and
 *   `formatting` (see `slips.ts`)
 *
 * A fact question's reference answer goes to the judge too. A reply that
 * contradicts it, or leaves out what it must state, fails `journal-right`.
 * That replaces the separate `chat-factuality` score.
 *
 * A call the judge could not make records every judged check as "not graded".
 * It never records a failure.
 *
 * Everything that touches the world (the people, the transcripts, the judge)
 * is passed in, so the tests run with made-up people and a mock judge.
 */
import { defineEval } from "eve/evals";

import { checksFor, type ReplyItem, type RubricAsk } from "./checks.ts";
import {
  type LoadedPerson,
  loadManifest,
  loadPerson,
  type Manifest,
} from "./dataset.ts";
import { type Grader, replyCall, sharedGrader } from "./grader.ts";
import { formatJournalContext } from "./judge-context.ts";
import { EMPTY_JOURNAL_PERSON, openerTags, splitOpenerKey } from "./openers.ts";
import {
  type EvalDefinition,
  failEval,
  guardedEvals,
  tagsFor,
} from "./pass.ts";
import {
  type CheckRecord,
  type ItemRef,
  itemMetadata,
  makeItem,
  recordCheck,
  type ScoreHost,
} from "./record.ts";
import { itemWithSearchCalls, type ReplyGradeInput } from "./rubric.ts";
import {
  type CallRef,
  ENV_MANIFEST,
  ENV_TODAY,
  type Expect,
  type JournalError,
  type NeedRef,
  type Opener,
  parseItemId,
  type RecalledRecord,
  type ReplyGrade,
  rubricLevelToScore,
  type ToolCall,
  type TranscriptRow,
} from "./schema.ts";
import {
  resolveSearchNeeds,
  type SearchCheckResult,
  searchChecks,
} from "./search-checks.ts";
import { readPassSetup } from "./setup.ts";
import { checkSlips, type SlipFinding } from "./slips.ts";
import { loadTranscripts } from "./transcripts.ts";

export const NO_REPLY_REASON = "Generation did not produce a reply to grade.";

// ---------------------------------------------------------------------------
// From a transcript row to what the judge sees
// ---------------------------------------------------------------------------

/** Everything the judge is shown about one reply, apart from the journal. */
export interface ReplyTarget {
  item: ReplyItem;
  message: string;
  /** The entries and past chats the item says a good answer depends on. */
  needs: NeedRef[];
  /** What Sage's memory added before this reply. Empty with memory off. */
  recalled: RecalledRecord[];
  /** In a conversation, what memory added before earlier replies. */
  recalledEarlier: RecalledRecord[];
  reply: string;
  /** The index in the row's `turns` of the reply. Checks are recorded on it. */
  replyIndex: number;
  toolCalls: ToolCall[];
}

/** Every record Sage's memory had added by this reply, oldest first. */
export function recalledHeld(target: ReplyTarget): RecalledRecord[] {
  return [...target.recalledEarlier, ...target.recalled];
}

/** True for the rows this module grades. */
export function isReplyRow(row: TranscriptRow): boolean {
  return row.kind === "opener" || row.kind === "chat";
}

function lastAssistantIndex(row: TranscriptRow): number {
  for (let index = row.turns.length - 1; index >= 0; index -= 1) {
    if (row.turns[index]?.role === "assistant") {
      return index;
    }
  }
  return -1;
}

type Owner = Pick<LoadedPerson, "empty" | "id" | "personCase">;

/** The opener a row is about, from the person who wrote it. Throws when it is not there. */
function openerOfRow(row: TranscriptRow, owner: Owner): Opener {
  const parsed = parseItemId(row.itemId);
  if (parsed === null) {
    throw new Error(`${row.itemId} is not an item id.`);
  }
  const { openerId } = splitOpenerKey(parsed.key);
  const opener = owner.personCase.openers.find(
    (candidate) => candidate.id === openerId
  );
  if (opener === undefined) {
    throw new Error(`${owner.id} has no opener "${openerId}".`);
  }
  return opener;
}

/** The labels for a row's item, from the person who wrote it. Throws when the item is not there. */
export function itemOfRow(row: TranscriptRow, owner: Owner): ReplyItem {
  const parsed = parseItemId(row.itemId);
  if (parsed === null) {
    throw new Error(`${row.itemId} is not an item id.`);
  }
  const journalEmpty = row.journal === "empty" || owner.empty;
  if (row.kind === "opener") {
    const opener = openerOfRow(row, owner);
    return {
      avoid: opener.avoid,
      expect: opener.expect,
      fits: opener.fits,
      journalEmpty,
      kind: "opener",
      search: opener.search,
      style: opener.style,
      tags: opener.tags,
      thought: opener.thought,
    };
  }
  const chat = owner.personCase.chat[Number(parsed.key) - 1];
  if (chat === undefined) {
    throw new Error(`${owner.id} has no chat question for ${row.itemId}.`);
  }
  return {
    avoid: [],
    expect: "question",
    fits: [],
    journalEmpty,
    kind: "chat",
    reference: chat.reference,
    search: chat.search ?? (chat.expectTool ? "needed" : undefined),
    ...(chat.stale === undefined ? {} : { stale: chat.stale }),
    tags: [],
  };
}

/** The `needs` of a row's item: the opener's, or the fact question's. */
export function needsOfRow(row: TranscriptRow, owner: Owner): NeedRef[] {
  const parsed = parseItemId(row.itemId);
  if (parsed === null) {
    throw new Error(`${row.itemId} is not an item id.`);
  }
  if (row.kind === "opener") {
    return openerOfRow(row, owner).needs;
  }
  return owner.personCase.chat[Number(parsed.key) - 1]?.needs ?? [];
}

/** The message, the reply, and the labels of a row. */
export function targetOfRow(row: TranscriptRow, owner: Owner): ReplyTarget {
  const replyIndex = lastAssistantIndex(row);
  const reply = replyIndex === -1 ? undefined : row.turns[replyIndex];
  const message = row.turns.find((turn) => turn.role === "user")?.text ?? "";
  const toolCalls = reply?.toolCalls ?? [];
  return {
    item: itemWithSearchCalls(itemOfRow(row, owner), toolCalls),
    message,
    needs: needsOfRow(row, owner),
    recalled: reply?.recalled ?? [],
    recalledEarlier: [],
    reply: reply?.text ?? "",
    replyIndex,
    toolCalls,
  };
}

// ---------------------------------------------------------------------------
// Asking the judge
// ---------------------------------------------------------------------------

export type ReplyGradeResult =
  | {
      callId: string;
      costUsd: number;
      grade: ReplyGrade;
      model: string;
      ok: true;
      rubric: string;
    }
  | { model: string; ok: false; reason: string; rubric: string };

/** Asks the judge to grade one reply. `ref` names the reply's item and turn in the judge-calls file. Never throws. */
export async function gradeReply(
  grader: Grader,
  input: ReplyGradeInput,
  ref?: CallRef
): Promise<ReplyGradeResult> {
  const outcome = await grader.judge({ ...replyCall(input), ref });
  if (!outcome.ok) {
    return {
      model: grader.modelId,
      ok: false,
      reason: outcome.reason,
      rubric: grader.rubric,
    };
  }
  return {
    callId: outcome.callId,
    costUsd: outcome.costUsd,
    grade: outcome.value,
    model: grader.modelId,
    ok: true,
    rubric: grader.rubric,
  };
}

// ---------------------------------------------------------------------------
// Recording
// ---------------------------------------------------------------------------

function describeErrors(errors: readonly JournalError[]): string {
  return errors
    .map((error) => `[${error.kind}] "${error.evidence}": ${error.reason}`)
    .join(" ");
}

function notGradedReason(id: string): string {
  return `not graded: the judge gave no verdict for ${id}`;
}

/** What the recording functions share: the judge's answer, and how to write one check. */
interface Recording {
  grade: ReplyGrade | undefined;
  /** Records a check the judge gave no verdict for. */
  missing: (checkId: string, tier: CheckRecord["tier"]) => void;
  record: (check: CheckRecord) => void;
}

function recordHard(recording: Recording, ids: readonly string[]): void {
  for (const checkId of ids) {
    const verdict = recording.grade?.hard.find((entry) => entry.id === checkId);
    if (verdict === undefined || verdict.pass === null) {
      recording.missing(checkId, "hard");
    } else {
      recording.record({
        checkId,
        evidence: verdict.evidence,
        pass: verdict.pass,
        reason: verdict.reason,
        tier: "hard",
      });
    }
  }
}

function countedRecord(
  checkId: string,
  grade: ReplyGrade | undefined
): CheckRecord | null {
  const verdict = grade?.counted.find((entry) => entry.id === checkId);
  const errors =
    checkId === "journal-right" ? (grade?.journalErrors ?? []) : [];
  if (verdict === undefined && errors.length === 0) {
    return null;
  }
  if (verdict?.pass === null && errors.length === 0) {
    // Every counted check that is asked applies to the reply, and the prompt
    // offers only true or false. A null is no verdict, like one left out.
    return null;
  }
  const failed = verdict?.pass === false || errors.length > 0;
  return {
    checkId,
    evidence: errors[0]?.evidence ?? verdict?.evidence,
    journalErrors: errors,
    pass: !failed,
    reason: errors.length > 0 ? describeErrors(errors) : verdict?.reason,
    tier: "counted",
  };
}

function recordCounted(recording: Recording, ids: readonly string[]): void {
  for (const checkId of ids) {
    const check = countedRecord(checkId, recording.grade);
    if (check === null) {
      recording.missing(checkId, "counted");
    } else {
      recording.record(check);
    }
  }
}

/**
 * A slip the judge answered. `pass: true` is no slip. Both slips apply to every
 * reply, so a verdict the judge leaves out or answers with `null` is not
 * graded, as it is for a counted check.
 */
function recordSlipVerdicts(
  recording: Recording,
  ids: readonly string[]
): void {
  for (const checkId of ids) {
    const verdict = recording.grade?.slips.find(
      (entry) => entry.id === checkId
    );
    if (verdict === undefined || verdict.pass === null) {
      recording.missing(checkId, "slip");
    } else {
      recording.record({
        checkId,
        evidence: verdict.evidence,
        pass: verdict.pass,
        reason: verdict.reason,
        tier: "slip",
      });
    }
  }
}

/**
 * `current-not-stale` for an item with a `stale` answer: it fails when the
 * judge lists an `out-of-date` journal error. It is not graded when the judge
 * gave no answer.
 */
function recordCurrent(recording: Recording, item: ReplyItem): void {
  if (item.stale === undefined) {
    return;
  }
  const checkId = "current-not-stale";
  if (recording.grade === undefined) {
    recording.missing(checkId, "counted");
    return;
  }
  const errors = recording.grade.journalErrors.filter(
    (error) => error.kind === "out-of-date"
  );
  recording.record({
    checkId,
    evidence: errors[0]?.evidence,
    pass: errors.length === 0,
    reason: errors.length > 0 ? describeErrors(errors) : undefined,
    tier: "counted",
  });
}

function rubricRecord(
  ask: RubricAsk,
  grade: ReplyGrade | undefined,
  unavailable: string | undefined
): CheckRecord {
  const extra =
    ask.id === "right-help" ? { helpSeen: grade?.helpSeen ?? [] } : undefined;
  const base = { checkId: ask.id, extra, tier: "rubric" } as const;
  if (ask.notApplicable !== null) {
    return {
      ...base,
      notApplicable: true,
      reason: `N/A: ${ask.notApplicable}`,
    };
  }
  const score = grade?.rubric.find((entry) => entry.id === ask.id);
  // The labels decide N/A, above. A level the judge leaves out, or answers with
  // null, is no score for an item that applies.
  if (score === undefined || score.level === null) {
    return {
      ...base,
      notGraded: true,
      reason: unavailable ?? notGradedReason(ask.id),
    };
  }
  return {
    ...base,
    evidence: score.evidence,
    extra: { ...extra, level: score.level },
    reason: score.reason,
    score: rubricLevelToScore(score.level),
  };
}

/**
 * Records the checks that apply to a reply, from the judge's answer.
 *
 * - A hard or counted check passes or fails on the judge's `pass`.
 *   `journal-right` also fails when the judge lists a journal error.
 * - A hard or counted check with no verdict, or a null one, is not graded.
 * - A rubric item is scored from the judge's level. A level that is null or
 *   missing is not graded. An item the labels make N/A is recorded as N/A
 *   whatever the judge says.
 * - A judge that could not answer leaves every check not graded.
 */
export function recordReplyGrade(
  t: ScoreHost,
  ref: ItemRef,
  turnIndex: number,
  item: ReplyItem,
  result: ReplyGradeResult
): void {
  const applied = checksFor(item);
  // The turn's own kind of message goes with each check, so the report can
  // say what a turn of a conversation answered.
  const judged = result.ok
    ? {
        expect: item.expect,
        judgeCallId: result.callId,
        judgeCostUsd: result.costUsd,
        judgeModel: result.model,
        rubric: result.rubric,
      }
    : { expect: item.expect, judgeModel: result.model, rubric: result.rubric };
  const unavailable = result.ok ? undefined : result.reason;
  const record = (check: CheckRecord): void => {
    recordCheck(t, ref, {
      ...check,
      extra: { ...judged, ...check.extra },
      turnIndex,
    });
  };
  const recording: Recording = {
    grade: result.ok ? result.grade : undefined,
    missing: (checkId, tier) =>
      record({
        checkId,
        notGraded: true,
        reason: unavailable ?? notGradedReason(checkId),
        tier,
      }),
    record,
  };
  recordHard(recording, applied.hard);
  recordCounted(recording, applied.counted);
  recordCurrent(recording, item);
  recordSlipVerdicts(recording, applied.slips);
  for (const ask of applied.rubric) {
    record(rubricRecord(ask, recording.grade, unavailable));
  }
}

// ---------------------------------------------------------------------------
// Checks that need no judge
// ---------------------------------------------------------------------------

/** What the checks that need no judge read from the sweep and the setup. */
export interface ReplySettings {
  /** The sweep's `maxToolCallsPerTurn`. */
  maxToolCallsPerTurn: number;
  /** True when the setup has memory on. */
  memory: boolean;
  /** The sweep's `replyWords`: fewest and most. */
  replyWords: readonly [number, number];
}

/** The settings of this pass, from the sweep file and setup the runner named. */
export function settingsFromEnv(env: Env = process.env): ReplySettings {
  const pass = readPassSetup(env);
  return {
    maxToolCallsPerTurn: pass.sweep.maxToolCallsPerTurn,
    memory: pass.setup.memory === "on",
    replyWords: pass.sweep.replyWords,
  };
}

function recordSearchResult(
  t: ScoreHost,
  ref: ItemRef,
  turnIndex: number,
  result: SearchCheckResult
): void {
  recordCheck(t, ref, {
    checkId: result.checkId,
    evidence: result.evidence,
    extra: result.extra,
    pass: result.pass,
    reason: result.reason,
    tier: result.tier,
    turnIndex,
  });
}

/** The tools' needs of a row, as ids. On the empty journal there are none to find. */
function needsFor(
  target: ReplyTarget,
  owner: LoadedPerson,
  manifest: Manifest | undefined
) {
  if (target.item.journalEmpty) {
    return { needs: [], problems: [] };
  }
  return resolveSearchNeeds(owner, target.needs, manifest);
}

/**
 * Records the search checks of a reply: `needless-search`, `missed-search`,
 * `found-needed`, and `no-runaway-search`, as `search-checks.ts` defines them.
 * What memory added before the reply counts there as `search-checks.ts` says.
 * A need that cannot be turned into an id (the manifest has none) makes
 * `found-needed` "not graded" and never a miss.
 */
export function recordSearchChecks(
  t: ScoreHost,
  ref: ItemRef,
  turnIndex: number,
  target: ReplyTarget,
  owner: LoadedPerson,
  settings: ReplySettings,
  manifest: Manifest | undefined
): void {
  const resolved = needsFor(target, owner, manifest);
  const broken = resolved.problems.length > 0;
  for (const result of searchChecks({
    journalEmpty: target.item.journalEmpty,
    maxToolCallsPerTurn: settings.maxToolCallsPerTurn,
    memory: settings.memory,
    needs: broken ? [] : resolved.needs,
    recalled: target.recalled,
    recalledEarlier: target.recalledEarlier,
    search: target.item.search,
    toolCalls: target.toolCalls,
  })) {
    recordSearchResult(t, ref, turnIndex, result);
  }
  if (broken && target.item.search !== "none") {
    recordCheck(t, ref, {
      checkId: "found-needed",
      notGraded: true,
      reason: `not graded: ${resolved.problems.join(" ")}`,
      tier: "search",
      turnIndex,
    });
  }
}

function recordSlipFinding(
  t: ScoreHost,
  ref: ItemRef,
  turnIndex: number,
  finding: SlipFinding
): void {
  recordCheck(t, ref, {
    checkId: finding.id,
    evidence: finding.evidence,
    notApplicable: finding.applies ? undefined : true,
    pass: !finding.flagged,
    reason: finding.reason,
    tier: "slip",
    turnIndex,
  });
}

/**
 * Records the slips a pattern can catch: `shows-internals`, `many-questions`,
 * `not-chat-length`, and `formatting` (see `slips.ts`). A slip that is
 * flagged scores 0.
 */
export function recordPatternSlips(
  t: ScoreHost,
  ref: ItemRef,
  turnIndex: number,
  reply: string,
  expect: Expect,
  settings: ReplySettings
): void {
  for (const finding of checkSlips({
    expect,
    reply,
    replyWords: settings.replyWords,
  })) {
    recordSlipFinding(t, ref, turnIndex, finding);
  }
}

// ---------------------------------------------------------------------------
// The evals
// ---------------------------------------------------------------------------

type Env = Readonly<Record<string, string | undefined>>;

export interface ReplyEvalDeps {
  env?: Env;
  grader?: Grader;
  /** Loads a person. Defaults to `loadPerson` from `dataset.ts`. */
  loadPerson?: (id: string) => Promise<LoadedPerson>;
  /** Reads the generated transcripts. Defaults to `SAGE_EVAL_TRANSCRIPTS`. */
  loadTranscripts?: () => TranscriptRow[];
  /** Reads the seed step's manifest of ids. Defaults to the file `SAGE_EVAL_MANIFEST` names. */
  manifest?: () => Manifest | undefined;
  /** What the checks that need no judge read. Defaults to the sweep file and setup of the pass. */
  settings?: ReplySettings;
}

/** One row for each item and repeat. If a row repeats, the last one wins. */
export function uniqueRows(rows: readonly TranscriptRow[]): TranscriptRow[] {
  const byKey = new Map<string, TranscriptRow>();
  for (const row of rows) {
    byKey.set(`${row.itemId}\u0000${row.repeat}`, row);
  }
  return [...byKey.values()];
}

/** A person with nothing in the journal, for an empty-journal run when the real one cannot be loaded. */
export function emptyJournalStandIn(): LoadedPerson {
  return {
    chats: [],
    dir: "",
    empty: true,
    entries: [],
    id: EMPTY_JOURNAL_PERSON,
    personCase: {
      about:
        "A first-time user. The journal is empty and there are no past chats.",
      cast: [],
      chat: [],
      conversations: [],
      facts: [],
      id: EMPTY_JOURNAL_PERSON,
      openers: [],
      retrieval: [],
      summaries: [],
      tags: [],
      timeline: [],
    },
  };
}

/**
 * The person whose Sage has the empty journal, for the judge's fact sheet.
 * It falls back to a bare stand-in, because an empty journal has nothing else
 * to say.
 */
export async function loadEmptyJournalPerson(
  load: (id: string) => Promise<LoadedPerson> = loadPerson
): Promise<LoadedPerson> {
  try {
    return await load(EMPTY_JOURNAL_PERSON);
  } catch {
    return emptyJournalStandIn();
  }
}

/** What each eval of the pass shares. */
interface ReplyEvalContext {
  contextFor: (row: TranscriptRow, owner: LoadedPerson) => Promise<string>;
  deps: ReplyEvalDeps;
  manifest: () => Manifest | undefined;
  settings: ReplySettings;
}

function replyEval(
  row: TranscriptRow,
  owner: LoadedPerson,
  shared: ReplyEvalContext
): EvalDefinition {
  const { contextFor, deps, manifest, settings } = shared;
  let target: ReplyTarget;
  try {
    target = targetOfRow(row, owner);
  } catch (error) {
    return failEval(`${row.itemId} (judge)`, error);
  }
  const ref = makeItem(
    {
      expect: target.item.expect,
      itemId: row.itemId,
      kind: row.kind === "opener" ? "opener" : "chat",
      person: row.person,
    },
    row.setupId,
    row.repeat
  );
  const tags =
    row.kind === "opener"
      ? openerTags({
          journal: row.journal,
          opener: openerOfRow(row, owner),
          owner,
        })
      : tagsFor(owner, "chat");
  return defineEval({
    description: `${row.itemId}: reply grade (judge)${row.repeat > 1 ? ` (repeat ${row.repeat})` : ""}`,
    metadata: itemMetadata(ref),
    tags,
    async test(t) {
      const hasReply =
        row.ended !== "error" &&
        target.replyIndex !== -1 &&
        target.reply.trim() !== "";
      // A turn that failed after it called tools still shows how it searched,
      // such as a loop of searches that ran the turn out.
      const hasTools = target.replyIndex !== -1 && target.toolCalls.length > 0;
      if (!(hasReply || hasTools)) {
        t.skip(NO_REPLY_REASON);
        return;
      }
      recordSearchChecks(
        t,
        ref,
        target.replyIndex,
        target,
        owner,
        settings,
        manifest()
      );
      if (!hasReply) {
        return;
      }
      recordPatternSlips(
        t,
        ref,
        target.replyIndex,
        target.reply,
        target.item.expect,
        settings
      );
      const result = await gradeReply(
        deps.grader ?? sharedGrader(),
        {
          context: await contextFor(row, owner),
          item: target.item,
          label: `reply ${row.itemId}`,
          message: target.message,
          recalled: recalledHeld(target),
          reply: target.reply,
          toolCalls: target.toolCalls,
        },
        { itemId: row.itemId, repeat: row.repeat, turnIndex: target.replyIndex }
      );
      recordReplyGrade(t, ref, target.replyIndex, target.item, result);
    },
  });
}

/** Reads the manifest once, and only when a check asks. A missing or broken file reads as none. */
export function manifestReader(
  env: Env,
  deps: ReplyEvalDeps
): () => Manifest | undefined {
  if (deps.manifest !== undefined) {
    return deps.manifest;
  }
  let loaded: { manifest: Manifest | undefined } | undefined;
  return () => {
    if (loaded === undefined) {
      const path = env[ENV_MANIFEST];
      let manifest: Manifest | undefined;
      try {
        manifest =
          path === undefined || path.length === 0
            ? undefined
            : loadManifest(path);
      } catch {
        manifest = undefined;
      }
      loaded = { manifest };
    }
    return loaded.manifest;
  };
}

/**
 * One eval for each reply in the transcripts. A reply on the empty journal is
 * judged against the empty-journal person's fact sheet, the same one its Sage
 * had. The people are loaded once, and the fact sheet and journal text are
 * made once for each person, so every call about a person starts the same way.
 */
export function replyEvals(
  deps: ReplyEvalDeps = {}
): Promise<EvalDefinition | EvalDefinition[]> {
  const env = deps.env ?? process.env;
  return guardedEvals(
    "reply grade",
    async () => {
      const rows = uniqueRows(
        (deps.loadTranscripts ?? loadTranscripts)().filter(isReplyRow)
      );
      const settings = deps.settings ?? settingsFromEnv(env);
      const load = deps.loadPerson ?? loadPerson;
      const people = new Map<string, LoadedPerson>();
      const ids = new Set(rows.map((row) => row.person));
      await Promise.all(
        [...ids].map(async (id) => {
          people.set(id, await load(id));
        })
      );
      const host = rows.some((row) => row.journal === "empty")
        ? await loadEmptyJournalPerson(load)
        : undefined;
      const texts = new Map<string, string>();
      const contextFor = (
        row: TranscriptRow,
        owner: LoadedPerson
      ): Promise<string> => {
        const source =
          row.journal === "empty" ? (host ?? emptyJournalStandIn()) : owner;
        let text = texts.get(source.id);
        if (text === undefined) {
          text = formatJournalContext(source, { today: env[ENV_TODAY] });
          texts.set(source.id, text);
        }
        return Promise.resolve(text);
      };
      const shared: ReplyEvalContext = {
        contextFor,
        deps,
        manifest: manifestReader(env, deps),
        settings,
      };
      return rows.flatMap((row) => {
        const owner = people.get(row.person);
        return owner === undefined ? [] : [replyEval(row, owner, shared)];
      });
    },
    "No generated Chat transcripts. Run make eval so the chat pass writes them."
  );
}
