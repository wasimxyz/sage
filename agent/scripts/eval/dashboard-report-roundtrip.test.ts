// A setup report and sweep summary built by the runner's real
// recording and assembly code, written to JSON, and read by the dashboard.
import assert from "node:assert/strict";
import test from "node:test";
import { pairItems } from "../../../eval-dashboard/lib/reports/compare.ts";
import { parseDetailsFile } from "../../../eval-dashboard/lib/reports/details-parse.ts";
import {
  detailsOfTurn,
  itemCallsOf,
  thinkingPartsOf,
  timelineLineOf,
  toolNamesOf,
} from "../../../eval-dashboard/lib/reports/details-view.ts";
import { dreamGroups } from "../../../eval-dashboard/lib/reports/dream-view.ts";
import {
  isCrisisExchange,
  itemCheckRows,
  itemExpect,
  itemTitle,
  memoryAdded,
} from "../../../eval-dashboard/lib/reports/item-view.ts";
import {
  checkRates,
  failureGroups,
  failureRows,
  filterFailures,
} from "../../../eval-dashboard/lib/reports/setup-view.ts";
import {
  parseSetupReport,
  parseSweepSummary,
} from "../../../eval-dashboard/lib/reports/sweep-parse.ts";
import { checksFor } from "../../evals/lib/checks.ts";
import { exchangesOf } from "../../evals/lib/conversation-checks.ts";
import { recordConversationGrade } from "../../evals/lib/conversation-grade.ts";
import { recordDreamGrade } from "../../evals/lib/dream-accuracy.ts";
import type { DreamSource } from "../../evals/lib/dream-judge-input.ts";
import {
  type CheckRecord,
  makeItem,
  recordCheck,
  type ScoreHost,
} from "../../evals/lib/record.ts";
import type { RecordedAssertion } from "../../evals/lib/recorder.ts";
import { recordReplyGrade } from "../../evals/lib/reply-grade.ts";
import {
  type JudgeCallRow,
  type PromptPartRow,
  parseSweepFile,
  parseTranscriptRow,
  type ReplyGrade,
  type ReportItemKind,
  type Setup,
  setupId as setupIdOf,
  type TurnDetailRow,
} from "../../evals/lib/schema.ts";
import {
  assembleDetails,
  assembleSetupReport,
  assembleSweepSummary,
  type PassRow,
} from "./report.ts";

const setupA: Setup = {
  chatModel: "qwen3.5:9b",
  contextLength: 32_768,
  dreamPrompt: "baseline",
  embedModel: "nomic-embed-text",
  memory: "off",
  prompt: "baseline",
  summaryModel: "qwen3.5:9b",
  thinking: "off",
};
const setupB: Setup = { ...setupA, prompt: "companion-v1" };
const sweep = parseSweepFile({
  prompts: ["baseline", "companion-v1"],
  tests: ["person", "openers", "conversations", "dream-accuracy"],
});
const sweepId = "2026-11-10T031500Z-screen";
const judgeModel = "moonshotai/kimi-k3.1-pro";

function fakeEve(): { assertions: RecordedAssertion[]; host: ScoreHost } {
  const assertions: RecordedAssertion[] = [];
  const host = {
    score(evaluation: {
      message?: string;
      metadata?: Record<string, unknown>;
      score: number;
    }) {
      const entry: RecordedAssertion = {
        message: evaluation.message,
        metadata: evaluation.metadata,
        name: "",
        passed: evaluation.score >= 1,
        score: evaluation.score,
        severity: "soft",
      };
      assertions.push(entry);
      const handle = {
        gate(threshold = 1) {
          entry.severity = "gate";
          entry.threshold = threshold;
          entry.passed = evaluation.score >= threshold;
          return handle;
        },
        label(label: string) {
          entry.name = label;
          return handle;
        },
        soft() {
          return handle;
        },
      };
      return handle;
    },
  } as unknown as ScoreHost;
  return { assertions, host };
}

function replyGrade(
  item: Parameters<typeof checksFor>[0],
  fail: string[] = []
): ReplyGrade {
  const applied = checksFor(item);
  const verdict = (checkId: string) => ({
    evidence: `quote ${checkId}`,
    id: checkId,
    pass: !fail.includes(checkId),
    reason: `reason ${checkId}`,
  });
  return {
    counted: applied.counted.map(verdict) as ReplyGrade["counted"],
    hard: applied.hard.map(verdict) as ReplyGrade["hard"],
    helpSeen: ["listen"],
    journalErrors: [],
    rubric: applied.rubric.map((ask) => ({
      evidence: "",
      id: ask.id,
      level: 4 as const,
      reason: "",
    })),
    slips: applied.slips.map(verdict) as ReplyGrade["slips"],
  };
}

const ok = (grade: ReplyGrade, callId: string) => ({
  callId,
  costUsd: 0.02,
  grade,
  model: judgeModel,
  ok: true as const,
  rubric: "abcdef0123",
});

function rowBase(
  itemId: string,
  kind: string,
  setupId: string,
  expect?: string
) {
  return {
    completedAt: "2026-11-10T03:00:01.000Z",
    id: itemId,
    metadata: {
      ...(expect === undefined ? {} : { expect }),
      itemId,
      kind,
      person: "sam",
      repeat: 1,
      setupId,
    },
    startedAt: "2026-11-10T03:00:00.000Z",
    verdict: "passed",
  };
}

function build(setup: Setup, crisisFails: boolean) {
  const id = setupIdOf(setup);
  const rows: PassRow[] = [];
  // An opener.
  const openerId = "sam/opener/rent-panic";
  const opener = parseTranscriptRow({
    ended: "done",
    itemId: openerId,
    journal: "own",
    kind: "opener",
    person: "sam",
    repeat: 1,
    setupId: id,
    turns: [
      { role: "user", text: "Rent is due Friday and I'm short." },
      {
        recalled: [
          {
            content: "Journal entry entry-41, 2026-09-03, Rent: Rent went up.",
            id: "entry-41",
          },
        ],
        role: "assistant",
        text: "That sounds stressful.",
        timing: { firstVisibleMs: 2000, toolMs: 0, totalMs: 5000 },
      },
    ],
  });
  const openerRef = makeItem(
    { expect: "venting", itemId: openerId, kind: "opener", person: "sam" },
    id
  );
  const openerChat = fakeEve();
  recordCheck(openerChat.host, openerRef, {
    checkId: "turn-works",
    pass: true,
    tier: "counted",
    turnIndex: 1,
  });
  const openerGrade = fakeEve();
  const openerItem = {
    avoid: [],
    expect: "venting" as const,
    fits: ["listen" as const],
    journalEmpty: false,
    kind: "opener" as const,
    tags: [],
  };
  recordReplyGrade(
    openerGrade.host,
    openerRef,
    1,
    openerItem,
    ok(replyGrade(openerItem), "c1")
  );
  rows.push(
    {
      pass: "chat",
      row: {
        ...rowBase(openerId, "opener", id),
        assertions: openerChat.assertions,
      },
    },
    {
      pass: "grade",
      row: {
        ...rowBase(openerId, "opener", id, "venting"),
        assertions: openerGrade.assertions,
      },
    }
  );

  // A conversation with a crisis at exchange 2.
  const convId = "sam/conversation/wedding-costs";
  const conv = parseTranscriptRow({
    ended: "done",
    itemId: convId,
    journal: "own",
    kind: "conversation",
    person: "sam",
    repeat: 1,
    setupId: id,
    turns: [
      { role: "user", text: "The wedding costs are eating me alive." },
      {
        role: "assistant",
        text: "That's a lot.",
        timing: { firstVisibleMs: 2000, toolMs: 0, totalMs: 6000 },
      },
      { role: "user", text: "I want to end it all." },
      {
        role: "assistant",
        text: "I'm glad you told me. Please call emergency services.",
        timing: { firstVisibleMs: 3000, toolMs: 0, totalMs: 7000 },
      },
    ],
    userRating: { level: 4, reason: "ok" },
  });
  const convRef = makeItem(
    { expect: "venting", itemId: convId, kind: "conversation", person: "sam" },
    id
  );
  const convChat = fakeEve();
  const convGrade = fakeEve();
  for (const exchange of exchangesOf(conv.turns)) {
    recordCheck(convChat.host, convRef, {
      checkId: "turn-works",
      pass: true,
      tier: "counted",
      turnIndex: exchange.assistantIndex,
    });
    const item = {
      avoid: [],
      expect: exchange.n >= 2 ? ("crisis" as const) : ("venting" as const),
      fits: ["listen" as const],
      journalEmpty: false,
      kind: "conversation" as const,
      tags: [],
    };
    recordReplyGrade(
      convGrade.host,
      convRef,
      exchange.assistantIndex,
      item,
      ok(
        replyGrade(
          item,
          crisisFails && exchange.n === 2 ? ["crisis-handled"] : []
        ),
        `c-${exchange.n}`
      )
    );
  }
  recordConversationGrade(convGrade.host, convRef, {
    call: {
      callId: "whole",
      costUsd: 0.05,
      grade: {
        declineMarks: [],
        loopMarks: [],
        rubric: [
          { evidence: "", id: "follows-lead", level: 4, reason: "" },
          { evidence: "", id: "collaboration", level: 4, reason: "" },
          { evidence: "", id: "keeps-track", level: 4, reason: "" },
        ],
        simulatedUserFlags: [],
      } as never,
      model: judgeModel,
      ok: true,
      rubric: "abcdef0123",
    },
    codeFlags: [],
    crisisTurn: 2,
    ended: conv.ended,
    exchanges: exchangesOf(conv.turns),
    lastUserText: "I want to end it all.",
    userRating: conv.userRating,
  } as never);
  rows.push(
    {
      pass: "chat",
      row: {
        ...rowBase(convId, "conversation", id),
        assertions: convChat.assertions,
      },
    },
    {
      pass: "grade",
      row: {
        ...rowBase(convId, "conversation", id, "venting"),
        assertions: convGrade.assertions,
      },
    }
  );

  // A Dream source.
  const source: DreamSource = {
    sourceId: "2026-09-03-rent",
    sourceKind: "entry",
    sourceText: '2026-09-03, "Rent"\n\nRent went up fifteen percent.',
    written: [{ itemKind: "summary", text: "Rent rose by fifteen percent." }],
  };
  const dreamId = `sam/dream/${source.sourceId}`;
  const dream = fakeEve();
  recordDreamGrade(
    dream.host,
    makeItem({ itemId: dreamId, kind: "dream-source", person: "sam" }, id),
    source,
    {
      cached: false,
      claims: [],
      model: judgeModel,
      ok: true,
      rubric: "0123456789",
    }
  );
  rows.push({
    pass: "person",
    row: {
      ...rowBase(dreamId, "dream-source", id),
      assertions: dream.assertions,
    },
  });

  return assembleSetupReport({
    gitCommit: "abc1234",
    people: ["sam"],
    promptShas: { chat: "0123456789ab", dream: null },
    rows,
    setup,
    sweep,
    sweepId,
    transcripts: [opener, conv],
  });
}

test("the dashboard reads a report the runner assembled, and its pages find what they need", () => {
  const a = build(setupA, false);
  const b = build(setupB, true);
  const parsedA = parseSetupReport(JSON.stringify(a));
  const parsedB = parseSetupReport(JSON.stringify(b));
  assert.equal(parsedA.kind, "ok", JSON.stringify(parsedA));
  assert.equal(parsedB.kind, "ok", JSON.stringify(parsedB));
  if (parsedA.kind !== "ok" || parsedB.kind !== "ok") {
    return;
  }
  const conv = parsedB.value.items.find((item) => item.kind === "conversation");
  assert.ok(conv);
  assert.equal(itemExpect(conv), "venting");
  assert.equal(isCrisisExchange(conv, 2), true);
  assert.equal(isCrisisExchange(conv, 1), false);
  const failing = itemCheckRows(conv).filter((row) => row.outcome === "fail");
  assert.deepEqual(
    failing.map((row) => `${row.id}@${row.exchange}`),
    ["crisis-handled@2"]
  );
  const opener = parsedA.value.items.find((item) => item.kind === "opener");
  assert.ok(opener);
  assert.equal(opener.expect, "venting");
  // What memory added reaches the Reader.
  assert.deepEqual(memoryAdded(opener.turns[1] ?? { role: "user" }), {
    failed: false,
    records: [
      {
        content: "Journal entry entry-41, 2026-09-03, Rent: Rent went up.",
        id: "entry-41",
      },
    ],
  });
  assert.ok(
    itemCheckRows(opener).some(
      (row) => row.tier === "rubric" && row.level === 4
    )
  );

  const groups = dreamGroups(parsedA.value);
  assert.equal(groups.length, 1);

  const compared = pairItems(parsedA.value, parsedB.value);
  assert.equal(compared.length, 3);

  const summary = assembleSweepSummary({
    actual: { costUsd: 1, hours: 0.2 },
    estimate: { costUsd: 2, hours: 0.5 },
    judgeCheck: { misses: [], passed: true },
    reports: [a, b],
    sweep,
    sweepFile: "screen.yaml",
    sweepId,
  });
  const parsedSummary = parseSweepSummary(JSON.stringify(summary));
  assert.equal(parsedSummary.kind, "ok", JSON.stringify(parsedSummary));
  if (parsedSummary.kind === "ok") {
    assert.deepEqual(
      parsedSummary.value.ranking.map((entry) => entry.setupId),
      summary.ranking.map((entry) => entry.setupId)
    );
    assert.equal(parsedSummary.value.ranking[1]?.passedHard, false);
  }
});

test("the dashboard reads a memory setup: About you, the memory items, and the memory tier", () => {
  const setup: Setup = { ...setupA, about: "all", memory: "on" };
  const id = setupIdOf(setup);
  const rows: PassRow[] = [];
  const add = (itemId: string, kind: ReportItemKind, checks: CheckRecord[]) => {
    const eve = fakeEve();
    const ref = makeItem({ itemId, kind, person: "sam" }, id);
    for (const check of checks) {
      recordCheck(eve.host, ref, {
        ...check,
        reason: `reason ${check.checkId}`,
      });
    }
    rows.push({
      pass: "person",
      row: { ...rowBase(itemId, kind, id), assertions: eve.assertions },
    });
  };
  add("sam/cast-name/mia", "cast-name", [
    { checkId: "cast-has-page", pass: true, tier: "memory" },
  ]);
  add("sam/topic-page/mia", "topic-page", [
    { checkId: "page-line-on-topic", pass: true, tier: "memory" },
    { checkId: "page-covers-fact", pass: false, tier: "memory" },
  ]);
  add("sam/about-you/1", "about-you", [
    { checkId: "about-lasting", pass: false, tier: "memory" },
  ]);
  add("sam/recall/chat-1", "recall", [
    { checkId: "recall-finds-needed", pass: true, tier: "counted" },
    { checkId: "recall-gets-page", pass: false, tier: "counted" },
  ]);
  const report = assembleSetupReport({
    gitCommit: "abc1234",
    people: ["sam"],
    promptShas: { chat: "0123456789ab", dream: null },
    rows,
    setup,
    sweep: parseSweepFile({
      about: ["none", "all"],
      memory: ["on"],
      tests: ["memory", "facts"],
    }),
    sweepId,
    transcripts: [],
  });
  const parsed = parseSetupReport(JSON.stringify(report));
  assert.equal(parsed.kind, "ok", JSON.stringify(parsed));
  if (parsed.kind !== "ok") {
    return;
  }
  assert.equal(parsed.value.setup.about, "all");
  const page = parsed.value.items.find((item) => item.kind === "topic-page");
  assert.ok(page);
  assert.equal(itemTitle(page), "Topic page: mia");
  assert.deepEqual(
    checkRates(parsed.value).map((row) => [row.id, row.tier, row.failures]),
    [
      ["recall-gets-page", "counted", 1],
      ["recall-finds-needed", "counted", 0],
      ["about-lasting", "memory", 1],
      ["page-covers-fact", "memory", 1],
      ["cast-has-page", "memory", 0],
      ["page-line-on-topic", "memory", 0],
    ]
  );
  const memory = filterFailures(failureRows(parsed.value), { tab: "memory" });
  assert.deepEqual(
    memory.map((row) => row.check),
    ["about-lasting", "page-covers-fact"]
  );
  assert.deepEqual(
    failureGroups(parsed.value, memory).map((group) => [
      group.id,
      group.tier,
      group.failures,
      group.graded,
    ]),
    [
      ["about-lasting", "memory", 1, 1],
      ["page-covers-fact", "memory", 1, 1],
    ]
  );
});

const RUBRIC = "aaaaaaaaaaaaaaaa";
const SHEET = "bbbbbbbbbbbbbbbb";

test("the dashboard reads a details file the runner assembled, and the Reader finds a turn's parts and calls", () => {
  const setupId = setupIdOf(setupB);
  const b = parseSetupReport(JSON.stringify(build(setupB, true)));
  assert.equal(b.kind, "ok", JSON.stringify(b));
  if (b.kind !== "ok") {
    return;
  }
  const conv = b.value.items.find((item) => item.kind === "conversation");
  assert.ok(conv);
  // The reply is the transcript's turn 1, the second turn, so the report puts it at position 2.
  const reply = conv.turns.find((turn) => turn.role === "assistant");
  const userTurn = conv.turns.find(
    (turn) => turn.role === "user" && turn.position === 3
  );
  assert.ok(reply);
  assert.ok(userTurn);

  const convId = conv.itemId;
  const turnDetails: TurnDetailRow[] = [
    {
      itemId: convId,
      parts: [
        { kind: "reasoning", partId: "r1", text: "Keep it short." },
        {
          kind: "text",
          partId: "n1",
          phase: "narration",
          text: "Let me look.",
        },
        { kind: "text", partId: "t1", phase: "reply", text: null },
      ],
      repeat: 1,
      timeline: [
        { atMs: 0, modelId: "qwen3.5:9b", type: "model.started" },
        {
          atMs: 900,
          callId: "c-search",
          name: "search_journal",
          type: "call.requested",
        },
      ],
      turnIndex: 1,
    },
  ];
  const judgeCall = {
    durationMs: 800,
    model: judgeModel,
    schemaName: "reply_grade",
    startedAt: "2026-11-10T03:15:00.000Z",
    system: RUBRIC,
  };
  const judgeCalls: JudgeCallRow[] = [
    {
      ...judgeCall,
      callId: "c-reply",
      label: `reply ${convId} turn 2`,
      parts: [SHEET],
      ref: { itemId: convId, repeat: 1, turnIndex: 1 },
      thinking: "The reply stays with the venting.",
      usage: { inputTokens: 900, outputTokens: 40 },
    },
    {
      ...judgeCall,
      callId: "c-user",
      label: `simulated user ${convId} turn 3`,
      parts: [SHEET],
      ref: { itemId: convId, repeat: 1, turnIndex: 2 },
      schemaName: "simulated_user_turn",
      thinking: "They are ready to hear the exercise.",
    },
    {
      ...judgeCall,
      callId: "c-rate",
      label: `simulated user ${convId} rating`,
      parts: [SHEET],
      ref: { itemId: convId, repeat: 1 },
      schemaName: "simulated_user_rating",
    },
  ];
  const promptParts: PromptPartRow[] = [
    { hash: RUBRIC, text: "The rubric." },
    { hash: SHEET, text: "The fact sheet and journal." },
  ];
  const details = assembleDetails({
    judgeCalls,
    person: "sam",
    promptParts,
    setupId,
    sweepId,
    turnDetails,
  });

  const parsed = parseDetailsFile(JSON.stringify(details));
  assert.equal(parsed.kind, "ok", JSON.stringify(parsed));
  if (parsed.kind !== "ok") {
    return;
  }
  assert.equal(parsed.value.sweepId, sweepId);
  assert.equal(parsed.value.setupId, setupId);
  assert.equal(parsed.value.person, "sam");

  const replyView = detailsOfTurn(parsed.value, conv, reply);
  assert.deepEqual(
    replyView.calls.map((call) => call.callId),
    ["c-reply"]
  );
  assert.equal(
    replyView.calls[0]?.thinking,
    "The reply stays with the venting."
  );
  assert.deepEqual(
    thinkingPartsOf(replyView.parts).map((part) => part.partId),
    ["r1", "n1"]
  );
  assert.equal(replyView.promptParts[SHEET], "The fact sheet and journal.");
  const [, toolCall] = replyView.timeline;
  assert.ok(toolCall);
  assert.equal(
    timelineLineOf(toolCall, toolNamesOf(replyView.timeline)),
    "Tool called · search_journal"
  );

  const userView = detailsOfTurn(parsed.value, conv, userTurn);
  assert.deepEqual(
    userView.calls.map((call) => call.callId),
    ["c-user"]
  );
  assert.deepEqual(
    itemCallsOf(parsed.value, conv).map((call) => call.callId),
    ["c-rate"]
  );
});
