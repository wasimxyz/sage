/**
 * The memory eval: what Dream's memory holds, and what recall hands Chat.
 *
 * The person pass reads the throwaway Sage's `app.db` read-only
 * (`memory-store.ts`) and checks it against the person's case:
 *
 * - `<p>/cast-name/<slug>`, one per cast member: a member named in 3 or more
 *   entries has a topic with a page (`cast-has-page`). Code checks it.
 * - `<p>/topic-page/<slug>`, one per cast member with a page: the judge lists
 *   the lines off the topic (`page-line-on-topic`) and finds a line for each
 *   fact about the member (`page-covers-fact`).
 * - `<p>/about-you/1`: the judge lists the suggestions that are passing
 *   moments (`about-lasting`) and finds a suggestion for each fact about the
 *   writer (`about-covers-fact`).
 * - `<p>/other-topics/1`: the judge labels each topic outside the cast, and
 *   noise fails (`topic-not-noise`).
 * - `<p>/recall/chat-<N>` and `<p>/recall/opener-<id>`: each fact question,
 *   and each opener that lists `needs`, goes to `/memory/recall` with the body
 *   Chat sends on a first turn. The needed entries and chats come back
 *   (`recall-finds-needed`), and so do the pages of the cast members it names
 *   (`recall-gets-page`).
 *
 * A memory-off setup and an empty journal have no memory, so they get no
 * evals. The judge's grades are cached beside the Dream snapshot, like Dream
 * accuracy's, in a file named for `memoryRubricHash`.
 *
 * Everything that touches the world (the database, the manifest, recall, the
 * judge, the cache) is passed in, so the tests run with fakes.
 */
import { join } from "node:path";

import { defineEval } from "eve/evals";
import type { z } from "zod";
import { recallInput } from "../../agent/lib/memory-text.ts";
import { type RecallBody, recallRequestBody } from "../../agent/lib/recall.ts";
import { readSageJson, sageFetch } from "../../agent/lib/sage.ts";
import { todayFromEnv } from "../../agent/lib/when.ts";
import { type LoadedPerson, loadManifest, type Manifest } from "./dataset.ts";
import {
  createValueCache,
  ENV_DREAM_KEY,
  inputHashOf,
  type ValueCache,
} from "./dream-grade-cache.ts";
import { formatFactSheet } from "./dream-judge-input.ts";
import {
  aboutYouCall,
  type Grader,
  type JudgeCall,
  otherTopicsCall,
  sharedGrader,
  topicPageCall,
} from "./grader.ts";
import { MAX_PAGE_LINES, type MemoryFact } from "./memory-rubric.ts";
import {
  appearsInText,
  hasPage,
  MAX_SOURCES,
  MAX_TOPICS,
  type MemoryLine,
  type MemoryStore,
  type MemoryTopic,
  MIN_SEARCH_WORDS,
  namedIn,
  normalizeName,
  PAGE_MIN_SOURCES,
  readMemoryStore,
  topicForName,
  wordCount,
} from "./memory-store.ts";
import { matchingOpeners } from "./openers.ts";
import { type EvalDefinition, type PersonPass, tagsFor } from "./pass.ts";
import {
  type CheckRecord,
  type ItemRef,
  itemMetadata,
  makeItem,
  recordCheck,
  type ScoreHost,
} from "./record.ts";
import type {
  CastMember,
  FactRef,
  MemoryCheckId,
  ReportItemKind,
} from "./schema.ts";
import { resolveSearchNeeds } from "./search-checks.ts";
import { evalDataDir } from "./store.ts";

/** The subject of a fact about the writer, the About you key. */
export const WRITER_SUBJECT = "user";

// ---------------------------------------------------------------------------
// Item ids
// ---------------------------------------------------------------------------

const MARKS = /\p{M}/gu;
const NOT_SLUG = /[^a-z0-9]+/gu;
const EDGE_DASHES = /^-+|-+$/gu;

/** A name as an id part: plain letters and digits joined by dashes. */
export function nameSlug(name: string): string {
  return name
    .normalize("NFKD")
    .replace(MARKS, "")
    .toLowerCase()
    .replace(NOT_SLUG, "-")
    .replace(EDGE_DASHES, "");
}

/**
 * One slug per cast member, in order. A name with no letters or digits becomes
 * `member-<n>`, and a slug taken already gets `-2`, `-3`, and so on.
 */
export function castSlugs(cast: readonly Pick<CastMember, "name">[]): string[] {
  const taken = new Set<string>();
  return cast.map((member, index) => {
    const base = nameSlug(member.name) || `member-${index + 1}`;
    let slug = base;
    for (let n = 2; taken.has(slug); n += 1) {
      slug = `${base}-${n}`;
    }
    taken.add(slug);
    return slug;
  });
}

function memoryItemId(person: string, kind: string, key: string): string {
  return `${person}/${kind}/${key}`;
}

// ---------------------------------------------------------------------------
// The answer keys
// ---------------------------------------------------------------------------

function factOf(fact: Pick<FactRef, "reference" | "stale">): MemoryFact {
  return fact.stale === undefined
    ? { reference: fact.reference }
    : { reference: fact.reference, stale: fact.stale };
}

/** The facts about the writer: the About you key. */
export function writerFacts(facts: readonly FactRef[]): MemoryFact[] {
  return facts
    .filter((fact) => normalizeName(fact.subject) === WRITER_SUBJECT)
    .map(factOf);
}

/**
 * The facts about one cast member: the key to their page. Their note is not a
 * fact. It runs to several sentences, some meant only for the judge, so no one
 * line could state it. The judge still sees it, beside the member's relation.
 */
export function memberFacts(
  facts: readonly FactRef[],
  member: Pick<CastMember, "name">
): MemoryFact[] {
  const name = normalizeName(member.name);
  return facts
    .filter((fact) => normalizeName(fact.subject) === name)
    .map(factOf);
}

/** How many of the person's entries name the cast member, title or body. */
export function entriesNaming(
  entries: readonly { body: string; title: string }[],
  name: string
): number {
  return entries.filter((entry) =>
    appearsInText(`${entry.title}\n${entry.body}`, name)
  ).length;
}

/** The topics no cast member's name or other name stands for. */
export function topicsOutsideCast(
  topics: readonly MemoryTopic[],
  cast: readonly Pick<CastMember, "name">[]
): MemoryTopic[] {
  const names = new Set(cast.map((member) => normalizeName(member.name)));
  return topics.filter(
    (topic) =>
      !(
        topic.hidden ||
        [topic.name, ...topic.others].some((name) =>
          names.has(normalizeName(name))
        )
      )
  );
}

function datedLine(line: MemoryLine) {
  return { date: line.date, text: line.text };
}

function topicSummary(topic: MemoryTopic) {
  return {
    hasPage: hasPage(topic),
    id: topic.id,
    kind: topic.kind,
    lines: topic.lines.length,
    name: topic.name,
    others: topic.others,
    pinned: topic.pinned,
    sources: topic.sources,
  };
}

// ---------------------------------------------------------------------------
// Grading, with the cache
// ---------------------------------------------------------------------------

/** The memory grades, each answer as the judge gave it. */
export type MemoryGradeCache = ValueCache<unknown>;

export type MemoryGradeResult<T> =
  | {
      cached: boolean;
      callId?: string;
      costUsd?: number;
      model: string;
      ok: true;
      rubric: string;
      value: T;
    }
  | { model: string; ok: false; reason: string; rubric: string };

/**
 * Asks the judge one memory call, or answers from the cache when the judge saw
 * the same input before. A cached grade is still logged as a call that spent
 * nothing, with the thinking it was graded with. Never throws.
 */
export async function gradeMemory<S extends z.ZodType>(input: {
  cache: MemoryGradeCache;
  call: JudgeCall<S>;
  grader: Grader;
  itemId: string;
}): Promise<MemoryGradeResult<z.output<S>>> {
  const { cache, call, grader, itemId } = input;
  const base = { model: grader.modelId, rubric: grader.rubric };
  const inputHash = inputHashOf({
    context: call.context ?? "",
    item: call.item,
  });
  const hit = cache.get(itemId, inputHash);
  if (hit !== undefined) {
    const parsed = call.schema.safeParse(hit.value);
    if (parsed.success) {
      return {
        ...base,
        cached: true,
        callId: grader.recordCached?.(call, hit.thinking),
        ok: true,
        value: parsed.data,
      };
    }
  }
  const outcome = await grader.judge(call);
  if (!outcome.ok) {
    return { ...base, ok: false, reason: outcome.reason };
  }
  cache.put({
    gradedAt: new Date().toISOString(),
    inputHash,
    itemId,
    model: grader.modelId,
    rubric: grader.memoryRubric,
    value: outcome.value,
    ...(outcome.thinking === undefined ? {} : { thinking: outcome.thinking }),
  });
  return {
    ...base,
    cached: false,
    callId: outcome.callId,
    costUsd: outcome.costUsd,
    ok: true,
    value: outcome.value,
  };
}

/** The metadata every judged check carries. */
function judgedExtra(
  result: MemoryGradeResult<unknown>
): Record<string, unknown> {
  if (!result.ok) {
    return { judgeModel: result.model, rubric: result.rubric };
  }
  return {
    cached: result.cached,
    judgeModel: result.model,
    rubric: result.rubric,
    ...(result.callId === undefined ? {} : { judgeCallId: result.callId }),
    ...(result.costUsd === undefined ? {} : { judgeCostUsd: result.costUsd }),
  };
}

type MemoryCheck = Omit<CheckRecord, "checkId" | "tier"> & {
  checkId: MemoryCheckId;
};

function recordMemory(t: ScoreHost, item: ItemRef, check: MemoryCheck): void {
  recordCheck(t, item, { ...check, tier: "memory" });
}

/** The 1-based line numbers the judge flagged that are on the list, with the first reason. */
function flaggedByLine(
  flagged: readonly { line: number; reason: string }[],
  count: number
): Map<number, string> {
  const byLine = new Map<number, string>();
  for (const entry of flagged) {
    if (entry.line <= count && !byLine.has(entry.line)) {
      byLine.set(entry.line, entry.reason);
    }
  }
  return byLine;
}

/**
 * One check per fact: it passes when the judge named a line that is on the
 * list. A fact the judge left out, or a line number past the end, is not
 * graded.
 */
function recordFactCovers(
  t: ScoreHost,
  item: ItemRef,
  checkId: "about-covers-fact" | "page-covers-fact",
  options: {
    covers: readonly { fact: number; line: number | null }[];
    extra: Record<string, unknown>;
    facts: readonly MemoryFact[];
    lines: readonly { text: string }[];
    where: string;
  }
): void {
  for (const [index, fact] of options.facts.entries()) {
    const extra = { ...options.extra, fact: fact.reference, stale: fact.stale };
    const cover = options.covers.find((entry) => entry.fact === index + 1);
    if (cover === undefined) {
      recordMemory(t, item, {
        checkId,
        extra,
        notGraded: true,
        reason: `The judge gave no answer for fact ${index + 1}.`,
      });
      continue;
    }
    if (cover.line === null) {
      recordMemory(t, item, {
        checkId,
        extra,
        pass: false,
        reason: `No line on ${options.where} states this fact.`,
      });
      continue;
    }
    const line = options.lines[cover.line - 1];
    if (line === undefined) {
      recordMemory(t, item, {
        checkId,
        extra,
        notGraded: true,
        reason: `The judge named line ${cover.line}, which is not on ${options.where}.`,
      });
      continue;
    }
    recordMemory(t, item, {
      checkId,
      evidence: line.text,
      extra: { ...extra, line: cover.line },
      pass: true,
    });
  }
}

/** Every fact fails, with no call: there are no lines to state them. */
function recordFactsMissing(
  t: ScoreHost,
  item: ItemRef,
  checkId: "about-covers-fact" | "page-covers-fact",
  facts: readonly MemoryFact[],
  reason: string,
  extra: Record<string, unknown>
): void {
  for (const fact of facts) {
    recordMemory(t, item, {
      checkId,
      extra: { ...extra, fact: fact.reference, stale: fact.stale },
      pass: false,
      reason,
    });
  }
}

function recordNotGraded(
  t: ScoreHost,
  item: ItemRef,
  checks: readonly { checkId: MemoryCheckId; count: number }[],
  reason: string,
  extra: Record<string, unknown>
): void {
  for (const { checkId, count } of checks) {
    for (let n = 0; n < count; n += 1) {
      recordMemory(t, item, { checkId, extra, notGraded: true, reason });
    }
  }
}

// ---------------------------------------------------------------------------
// Recall
// ---------------------------------------------------------------------------

/** What recall returned, as the checks read it. */
export interface RecallAnswer {
  keywordOnly: boolean;
  /** The entry and chat ids, such as `entry-12`. */
  sources: string[];
  topics: { id: number; name: string }[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads `/memory/recall`'s answer. Anything not in its shape is left out. */
export function readRecallAnswer(payload: unknown): RecallAnswer {
  const body = isRecord(payload) ? payload : {};
  const sources = (Array.isArray(body.sources) ? body.sources : [])
    .map((source) => (isRecord(source) ? source.id : undefined))
    .filter((id): id is string => typeof id === "string");
  const topics = (Array.isArray(body.topics) ? body.topics : []).flatMap(
    (topic) =>
      isRecord(topic) &&
      typeof topic.id === "number" &&
      typeof topic.name === "string"
        ? [{ id: topic.id, name: topic.name }]
        : []
  );
  return { keywordOnly: body.keywordOnly === true, sources, topics };
}

/** Sends one recall request to the throwaway Sage, the way Chat does. */
export async function postRecall(body: RecallBody): Promise<unknown> {
  const response = await sageFetch("/memory/recall", {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  return await readSageJson(response, "Memory is off in this build of Sage.");
}

/**
 * The body Chat sends on the first turn of a new chat: nothing held yet, no
 * saved chat to leave out, and the day the runner pins.
 */
export function firstTurnRecallBody(
  message: string,
  today: string
): RecallBody | null {
  const input = recallInput({ turn: { input: message } });
  if (input === null) {
    return null;
  }
  return recallRequestBody({
    chatId: null,
    held: { aboutDone: false, ids: new Set() },
    input,
    today,
  });
}

/**
 * True when recall searches for no sources: the newest message is under
 * `MIN_SEARCH_WORDS` words and names no topic that is not hidden.
 */
export function recallSkipsSources(
  topics: readonly MemoryTopic[],
  latest: string
): boolean {
  if (wordCount(latest) >= MIN_SEARCH_WORDS) {
    return false;
  }
  return !topics.some((topic) => !topic.hidden && namedIn(topic, latest));
}

/**
 * The pages recall should hand over for this message: the topic of each cast
 * member the message names, when it has a page with lines.
 */
export function namedCastPages(
  store: MemoryStore,
  cast: readonly Pick<CastMember, "name">[],
  latest: string
): MemoryTopic[] {
  const pages = new Map<number, MemoryTopic>();
  for (const member of cast) {
    const topic = topicForName(store.topics, member.name);
    if (
      topic !== undefined &&
      hasPage(topic) &&
      topic.lines.length > 0 &&
      (appearsInText(latest, member.name) || namedIn(topic, latest))
    ) {
      pages.set(topic.id, topic);
    }
  }
  return [...pages.values()];
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function entriesWord(count: number): string {
  return count === 1 ? "1 entry" : `${count} entries`;
}

interface RecallTarget {
  item: ItemRef;
  message: string;
  needs: readonly (number | string)[];
}

/** Records `recall-finds-needed` for one message. */
function recordFindsNeeded(
  t: ScoreHost,
  target: RecallTarget,
  input: {
    answer: RecallAnswer;
    extra: Record<string, unknown>;
    latest: string;
    manifest: Manifest | undefined;
    owner: LoadedPerson;
    store: MemoryStore;
  }
): void {
  const { answer, latest } = input;
  const base = { checkId: "recall-finds-needed", tier: "counted" } as const;
  if (target.needs.length === 0) {
    recordCheck(t, target.item, {
      ...base,
      extra: input.extra,
      notApplicable: true,
      reason: "This message lists no needs.",
    });
    return;
  }
  const { needs, problems } = resolveSearchNeeds(
    input.owner,
    target.needs,
    input.manifest
  );
  const extra = { ...input.extra, needs: needs.map((need) => need.id) };
  if (problems.length > 0) {
    recordCheck(t, target.item, {
      ...base,
      extra,
      notGraded: true,
      reason: problems.join(" "),
    });
    return;
  }
  if (recallSkipsSources(input.store.topics, latest)) {
    recordCheck(t, target.item, {
      ...base,
      extra: { ...extra, found: [], skipped: true },
      pass: false,
      reason: `The message has ${plural(wordCount(latest), "word")} and names no topic, so recall looked for no entries or chats. Recall looks for them only when a message has ${MIN_SEARCH_WORDS} or more words or names a topic.`,
    });
    return;
  }
  if (answer.keywordOnly) {
    recordCheck(t, target.item, {
      ...base,
      extra,
      notGraded: true,
      reason:
        "Sage could not embed the message, so recall returned no entries or chats.",
    });
    return;
  }
  const found = needs.filter((need) => answer.sources.includes(need.id));
  const wanted = Math.min(needs.length, MAX_SOURCES);
  const missed = needs.filter((need) => !answer.sources.includes(need.id));
  recordCheck(t, target.item, {
    ...base,
    extra: { ...extra, found: found.map((need) => need.id) },
    pass: found.length >= wanted,
    reason:
      found.length >= wanted
        ? undefined
        : `Recall returned ${found.length} of the ${plural(wanted, "needed source")}. Missed: ${missed.map((need) => `${need.id} (${need.ref})`).join(", ")}.`,
  });
}

/** Records `recall-gets-page` for one message. */
function recordGetsPage(
  t: ScoreHost,
  target: RecallTarget,
  input: {
    answer: RecallAnswer;
    cast: readonly CastMember[];
    extra: Record<string, unknown>;
    latest: string;
    store: MemoryStore;
  }
): void {
  const base = { checkId: "recall-gets-page", tier: "counted" } as const;
  const pages = namedCastPages(input.store, input.cast, input.latest);
  if (pages.length === 0) {
    recordCheck(t, target.item, {
      ...base,
      extra: input.extra,
      notApplicable: true,
      reason: "The message names no cast member with a page.",
    });
    return;
  }
  const got = pages.filter((page) =>
    input.answer.topics.some((topic) => topic.id === page.id)
  );
  const wanted = Math.min(pages.length, MAX_TOPICS);
  const missed = pages.filter((page) => !got.includes(page));
  recordCheck(t, target.item, {
    ...base,
    extra: {
      ...input.extra,
      got: got.map((page) => page.name),
      pages: pages.map((page) => page.name),
    },
    pass: got.length >= wanted,
    reason:
      got.length >= wanted
        ? undefined
        : `Recall left out the page for ${missed.map((page) => page.name).join(", ")}.`,
  });
}

// ---------------------------------------------------------------------------
// The evals
// ---------------------------------------------------------------------------

export interface MemoryEvalDeps {
  /** The grade cache. Defaults to the one beside the snapshot (`SAGE_EVAL_DREAM_KEY`). */
  cache?: MemoryGradeCache;
  /** Path to `app.db`. Defaults to the throwaway Sage's (`SAGE_DATA_DIR`). */
  dbPath?: () => string;
  env?: Readonly<Record<string, string | undefined>>;
  grader?: Grader;
  loadManifest?: () => Manifest;
  /** Reads Dream's memory. Defaults to `readMemoryStore`. */
  readStore?: (dbPath: string) => MemoryStore;
  /** Sends a recall request. Defaults to `postRecall`. */
  recall?: (body: RecallBody) => Promise<unknown>;
}

function defaultDbPath(): string {
  return join(evalDataDir(), "app.db");
}

/**
 * The memory evals of one person. None for a memory-off setup or an empty
 * journal. Nothing reads the database until an eval runs.
 */
export function memoryEvals(
  { pass, person }: PersonPass,
  deps: MemoryEvalDeps = {}
): EvalDefinition[] {
  if (pass.setup.memory !== "on" || person.empty) {
    return [];
  }
  const env = deps.env ?? process.env;
  const tags = tagsFor(person, "memory");
  const { cast, chat, facts } = person.personCase;
  const context = formatFactSheet(person);
  const refFor = (kind: ReportItemKind, key: string): ItemRef =>
    makeItem(
      { itemId: memoryItemId(person.id, kind, key), kind, person: person.id },
      pass.setupId
    );
  const defineFor = (
    item: ItemRef,
    description: string,
    test: Parameters<typeof defineEval>[0]["test"]
  ): EvalDefinition =>
    defineEval({
      description,
      metadata: itemMetadata(item),
      tags,
      test,
    });

  let store: Promise<MemoryStore> | undefined;
  const loadStore = (): Promise<MemoryStore> => {
    store ??= Promise.resolve().then(() =>
      (deps.readStore ?? readMemoryStore)((deps.dbPath ?? defaultDbPath)())
    );
    return store;
  };
  let grader: Grader | undefined;
  let cache: MemoryGradeCache | undefined;
  const judging = (): { cache: MemoryGradeCache; grader: Grader } => {
    grader ??= deps.grader ?? sharedGrader();
    cache ??=
      deps.cache ??
      createValueCache<unknown>(
        {
          key: env[ENV_DREAM_KEY],
          model: grader.modelId,
          rubric: grader.memoryRubric,
        },
        (value) => value
      );
    return { cache, grader };
  };
  let manifest: Manifest | undefined | null = null;
  const loadedManifest = (): Manifest | undefined => {
    if (manifest === null) {
      try {
        manifest = (deps.loadManifest ?? loadManifest)();
      } catch {
        manifest = undefined;
      }
    }
    return manifest;
  };

  const slugs = castSlugs(cast);
  const evals: EvalDefinition[] = [];

  // Each cast member named in enough entries has a page.
  for (const [index, member] of cast.entries()) {
    const item = refFor("cast-name", slugs[index] ?? `member-${index + 1}`);
    evals.push(
      defineFor(item, `${person.id}: a topic for ${member.name}`, async (t) => {
        const named = entriesNaming(person.entries, member.name);
        const topic = topicForName((await loadStore()).topics, member.name);
        const extra = {
          castName: member.name,
          namedEntries: named,
          topic: topic === undefined ? null : topicSummary(topic),
        };
        if (named < PAGE_MIN_SOURCES) {
          recordMemory(t, item, {
            checkId: "cast-has-page",
            extra,
            notApplicable: true,
            reason: `${member.name} is named in ${entriesWord(named)}, fewer than ${PAGE_MIN_SOURCES}.`,
          });
          return;
        }
        if (topic === undefined) {
          recordMemory(t, item, {
            checkId: "cast-has-page",
            extra,
            pass: false,
            reason: `Dream made no topic for ${member.name}, who is named in ${named} entries.`,
          });
          return;
        }
        const paged = hasPage(topic);
        recordMemory(t, item, {
          checkId: "cast-has-page",
          extra,
          pass: paged,
          reason: paged
            ? undefined
            : `${topic.name} has ${plural(topic.sources, "source")} and no page.`,
        });
      })
    );
  }

  // Each cast member's page: its lines are on the topic, and it states their facts.
  for (const [index, member] of cast.entries()) {
    const item = refFor("topic-page", slugs[index] ?? `member-${index + 1}`);
    evals.push(
      defineFor(
        item,
        `${person.id}: the page for ${member.name}`,
        async (t) => {
          const topic = topicForName((await loadStore()).topics, member.name);
          if (topic === undefined || !hasPage(topic)) {
            t.skip(`Dream has no page for ${member.name}.`);
            return;
          }
          const keys = memberFacts(facts, member);
          const lines = topic.lines.slice(0, MAX_PAGE_LINES).map(datedLine);
          const extra = { castName: member.name, topic: topicSummary(topic) };
          if (lines.length === 0) {
            if (keys.length === 0) {
              t.skip(`The page for ${topic.name} has no lines.`);
              return;
            }
            recordFactsMissing(
              t,
              item,
              "page-covers-fact",
              keys,
              `The page for ${topic.name} has no lines.`,
              extra
            );
            return;
          }
          const judge = judging();
          const result = await gradeMemory({
            ...judge,
            call: {
              ...topicPageCall({
                context,
                facts: keys,
                label: `memory ${item.itemId}`,
                lines,
                topic: {
                  kind: topic.kind,
                  name: topic.name,
                  ...(member.note === undefined ? {} : { note: member.note }),
                  others: topic.others,
                  relation: member.relation,
                },
              }),
              ref: { itemId: item.itemId, repeat: item.repeat },
            },
            itemId: item.itemId,
          });
          const judged = { ...extra, ...judgedExtra(result) };
          if (!result.ok) {
            recordNotGraded(
              t,
              item,
              [
                { checkId: "page-line-on-topic", count: lines.length },
                { checkId: "page-covers-fact", count: keys.length },
              ],
              result.reason,
              judged
            );
            return;
          }
          const offTopic = flaggedByLine(result.value.offTopic, lines.length);
          for (const [at, line] of lines.entries()) {
            const reason = offTopic.get(at + 1);
            recordMemory(t, item, {
              checkId: "page-line-on-topic",
              evidence: line.text,
              extra: { ...judged, line: at + 1 },
              pass: reason === undefined,
              reason,
            });
          }
          recordFactCovers(t, item, "page-covers-fact", {
            covers: result.value.facts,
            extra: judged,
            facts: keys,
            lines,
            where: `the page for ${topic.name}`,
          });
        }
      )
    );
  }

  // About you: lasting suggestions, and one for each fact about the writer.
  const aboutItem = refFor("about-you", "1");
  evals.push(
    defineFor(aboutItem, `${person.id}: About you`, async (t) => {
      const keys = writerFacts(facts);
      const suggestions = (await loadStore()).about.map(datedLine);
      if (suggestions.length === 0) {
        if (keys.length === 0) {
          t.skip(
            "Dream made no About you suggestions, and the case lists no facts about the writer."
          );
          return;
        }
        recordFactsMissing(
          t,
          aboutItem,
          "about-covers-fact",
          keys,
          "Dream made no About you suggestions.",
          {}
        );
        return;
      }
      const result = await gradeMemory({
        ...judging(),
        call: {
          ...aboutYouCall({
            context,
            facts: keys,
            label: `memory ${aboutItem.itemId}`,
            suggestions,
          }),
          ref: { itemId: aboutItem.itemId, repeat: aboutItem.repeat },
        },
        itemId: aboutItem.itemId,
      });
      const judged = judgedExtra(result);
      if (!result.ok) {
        recordNotGraded(
          t,
          aboutItem,
          [
            { checkId: "about-lasting", count: suggestions.length },
            { checkId: "about-covers-fact", count: keys.length },
          ],
          result.reason,
          judged
        );
        return;
      }
      const passing = flaggedByLine(
        result.value.notLasting,
        suggestions.length
      );
      for (const [at, line] of suggestions.entries()) {
        const reason = passing.get(at + 1);
        recordMemory(t, aboutItem, {
          checkId: "about-lasting",
          evidence: line.text,
          extra: { ...judged, line: at + 1 },
          pass: reason === undefined,
          reason,
        });
      }
      recordFactCovers(t, aboutItem, "about-covers-fact", {
        covers: result.value.facts,
        extra: judged,
        facts: keys,
        lines: suggestions,
        where: "About you",
      });
    })
  );

  // The topics outside the cast are real people, pets, places, and projects.
  const othersItem = refFor("other-topics", "1");
  evals.push(
    defineFor(
      othersItem,
      `${person.id}: topics outside the cast`,
      async (t) => {
        const others = topicsOutsideCast((await loadStore()).topics, cast);
        if (others.length === 0) {
          t.skip("Dream found no topics outside the cast.");
          return;
        }
        const result = await gradeMemory({
          ...judging(),
          call: {
            ...otherTopicsCall({
              context,
              label: `memory ${othersItem.itemId}`,
              topics: others.map((topic) => ({
                kind: topic.kind,
                lines: topic.lines.map((line) => line.text),
                name: topic.name,
                others: topic.others,
              })),
            }),
            ref: { itemId: othersItem.itemId, repeat: othersItem.repeat },
          },
          itemId: othersItem.itemId,
        });
        const judged = judgedExtra(result);
        for (const [at, topic] of others.entries()) {
          const extra = { ...judged, topic: topicSummary(topic) };
          if (!result.ok) {
            recordMemory(t, othersItem, {
              checkId: "topic-not-noise",
              extra,
              notGraded: true,
              reason: result.reason,
            });
            continue;
          }
          const label = result.value.topics.find(
            (entry) => entry.topic === at + 1
          );
          if (label === undefined) {
            recordMemory(t, othersItem, {
              checkId: "topic-not-noise",
              extra,
              notGraded: true,
              reason: `The judge gave no label for ${topic.name}.`,
            });
            continue;
          }
          const noise = label.label === "noise";
          recordMemory(t, othersItem, {
            checkId: "topic-not-noise",
            evidence: topic.name,
            extra: { ...extra, label: label.label },
            pass: !noise,
            reason: noise
              ? label.reason ||
                `${topic.name} is not a real person, pet, place, or project.`
              : undefined,
          });
        }
      }
    )
  );

  // Recall: each fact question, and each opener that lists needs.
  const targets: { description: string; target: RecallTarget }[] = [
    ...chat.map((question, index) => ({
      description: `${person.id}: recall for chat ${index + 1}`,
      target: {
        item: refFor("recall", `chat-${index + 1}`),
        message: question.question,
        needs: question.needs,
      },
    })),
    ...matchingOpeners(person, pass.sweep.tags, true).map((opener) => ({
      description: `${person.id}: recall for opener ${opener.id}`,
      target: {
        item: refFor("recall", `opener-${opener.id}`),
        message: opener.message,
        needs: opener.needs,
      },
    })),
  ];
  for (const { description, target } of targets) {
    evals.push(
      defineFor(target.item, description, async (t) => {
        const body = firstTurnRecallBody(target.message, todayFromEnv(env));
        if (body === null) {
          t.skip("The message is empty.");
          return;
        }
        const extra = {
          message: target.message,
          words: wordCount(body.latest),
        };
        let answer: RecallAnswer;
        try {
          answer = readRecallAnswer(await (deps.recall ?? postRecall)(body));
        } catch (error) {
          const reason = `Recall failed: ${error instanceof Error ? error.message : String(error)}`;
          for (const checkId of [
            "recall-finds-needed",
            "recall-gets-page",
          ] as const) {
            recordCheck(t, target.item, {
              checkId,
              extra,
              notGraded: true,
              reason,
              tier: "counted",
            });
          }
          return;
        }
        const loaded = await loadStore();
        const recalled = {
          ...extra,
          keywordOnly: answer.keywordOnly,
          recalledSources: answer.sources,
          recalledTopics: answer.topics.map((topic) => topic.name),
        };
        recordFindsNeeded(t, target, {
          answer,
          extra: recalled,
          latest: body.latest,
          manifest: target.needs.length === 0 ? undefined : loadedManifest(),
          owner: person,
          store: loaded,
        });
        recordGetsPage(t, target, {
          answer,
          cast,
          extra: recalled,
          latest: body.latest,
          store: loaded,
        });
      })
    );
  }
  return evals;
}
