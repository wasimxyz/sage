// The hours and dollars a sweep will take, before it starts.
//
// Hours come from the last report's timings for each chat model, else from
// the defaults below, plus the Dream runs the cache cannot answer. Dollars
// come from the judge's and the simulated user's token counts at the
// gateway's prices, and include the judge check that every sweep runs first.
// On the Claude plan nothing is billed unless usage credits are on: the dollars are what the calls would
// cost at API prices, next to the number of calls and tokens, which is what
// uses up the plan's limits. A cloud model the sweep names for Chat or Dream
// runs where the judge does, so its dollars count the same way. These are
// rough: the point is to catch a sweep that would take three nights or blow
// the spending cap, not to predict the minute.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { isCloudModel } from "../../evals/lib/cloud-models.ts";
import { costUsd } from "../../evals/lib/prices.ts";
import {
  type Cloud,
  parseSetupReport,
  REPORT_SUFFIX,
  type Setup,
  type SetupReport,
  type SweepFile,
} from "../../evals/lib/schema.ts";
import { DEFAULT_PRICE, type ModelPrice } from "./cloud.ts";
import type { PlanGroup, RunPlan } from "./plan.ts";

/** What the estimate assumes when it has nothing better. Seconds unless noted. */
export const ESTIMATE_DEFAULTS = {
  buildMinutes: 3,
  // Calls, not seconds. A Chat reply often searches the journal first, then
  // answers.
  cloudChatCallsPerReply: 2,
  // Calls, not seconds. With memory off, Dream summarizes each entry once.
  // With memory on, it also lists the names, a page of lines for each topic
  // the entry touches, and the About you lines.
  cloudDreamCallsPerEntry: { off: 1, on: 4 },
  // One judge call per source. A cached grade costs nothing, so a run that
  // reuses its grades takes less.
  dreamAccuracySecondsPerSource: 20,
  dreamSecondsPerEntry: { off: 30, on: 60 },
  eveStartSeconds: 25,
  gradeTailMinutes: 3,
  // About 20 seconds a call, two at a time. The check runs before any local work.
  judgeCheckSecondsPerItem: 10,
  // One judge call each for About you and the topics outside the cast, and one
  // for each cast member's page. A cached grade costs nothing.
  memorySecondsPerCall: 20,
  modelLoadSeconds: 30,
  personCheckSeconds: 4,
  // One recall request for each fact question and each opener with needs. Sage
  // embeds the message and searches, with no model reply.
  recallSecondsPerMessage: 2,
  replySeconds: { off: 25, on: 60 },
  sageStartSeconds: 20,
  // The simulated user's call for each person message after the opening.
  simulatedUserSeconds: 5,
} as const;

/** Tokens per cloud call. The judge's prompt is mostly a cacheable prefix. */
export const ESTIMATE_TOKENS = {
  // A cloud chat model's call: Chat's instructions and tools, which repeat,
  // then the conversation and any journal the search found.
  cloudChatCall: {
    cachedInputTokens: 4000,
    inputTokens: 6000,
    outputTokens: 300,
  },
  // A cloud summary model's Dream call: the prompt, then an entry or a window of it.
  cloudDreamCall: { inputTokens: 2500, outputTokens: 400 },
  // One call for a whole conversation: the journal, then every exchange.
  conversationJudge: {
    cachedInputTokens: 9600,
    inputTokens: 16_000,
    outputTokens: 1500,
  },
  dreamSourceJudge: { inputTokens: 5000, outputTokens: 1000 },
  factJudge: { inputTokens: 3000, outputTokens: 400 },
  // The fact sheet, then a page of lines, the suggestions, or the topics.
  memoryJudge: { inputTokens: 4000, outputTokens: 1500 },
  replyJudge: {
    cachedInputTokens: 9600,
    inputTokens: 12_000,
    outputTokens: 2000,
  },
  // The person's last call: the card and the whole conversation, then a rating.
  simulatedUserRating: { inputTokens: 3000, outputTokens: 120 },
  simulatedUserTurn: { inputTokens: 2000, outputTokens: 250 },
} as const;

export function dreamMissKey(dreamKeyId: string, person: string): string {
  return `${dreamKeyId}:${person}`;
}

/** Seconds per Chat reply, by chat model, from the newest report that has timings for it. */
export type TimingHistory = Map<string, number>;

/** The mean wait for a whole reply in a report, in seconds. Null when it has no timings. */
export function secondsPerReply(report: SetupReport): number | null {
  const totals: number[] = [];
  for (const item of report.items) {
    for (const turn of item.turns) {
      if (turn.role === "assistant" && turn.timing !== undefined) {
        totals.push(turn.timing.totalMs);
      }
    }
  }
  if (totals.length === 0) {
    return null;
  }
  return totals.reduce((sum, ms) => sum + ms, 0) / totals.length / 1000;
}

export function loadTimingHistory(reportsDir: string): TimingHistory {
  const history: TimingHistory = new Map();
  let names: string[];
  try {
    names = readdirSync(reportsDir).filter((name) =>
      name.endsWith(REPORT_SUFFIX)
    );
  } catch {
    return history;
  }
  const dated = names
    .map((name) => ({ mtime: statSync(join(reportsDir, name)).mtimeMs, name }))
    .sort((a, b) => b.mtime - a.mtime);
  for (const { name } of dated) {
    try {
      const report = parseSetupReport(
        JSON.parse(readFileSync(join(reportsDir, name), "utf8")),
        name
      );
      const seconds = secondsPerReply(report);
      const key = historyKey(report.setup.chatModel, report.setup.thinking);
      if (seconds !== null && !history.has(key)) {
        history.set(key, seconds);
      }
    } catch {
      // An old or damaged report does not help the estimate.
    }
  }
  return history;
}

export function historyKey(chatModel: string, thinking: string): string {
  return `${chatModel}|${thinking === "off" ? "off" : "on"}`;
}

export interface EstimateInput {
  /** `dreamMissKey` of each group and person whose Dream the cache cannot answer. */
  dreamMisses: ReadonlySet<string>;
  history: TimingHistory;
  /**
   * The items of the judge check, which every sweep runs first. A Dream item
   * costs one source grade, a reply item one reply grade, and a memory item
   * one memory grade. Leave it out for a plan that has no check.
   */
  judgeCheck?: {
    /** Whole-conversation grades. Each conversation item's graded replies count as `replyItems`. */
    conversationItems?: number;
    dreamItems: number;
    /** Only when the sweep tests memory. */
    memoryItems?: number;
    replyItems: number;
  };
  plan: RunPlan;
  prices: {
    /**
     * API prices for the cloud models the sweep names for Chat or
     * Dream, by the name the sweep uses. A cloud model missing here is priced
     * at `DEFAULT_PRICE`.
     */
    cloudModels?: Readonly<Record<string, ModelPrice>>;
    judge: ModelPrice;
    simulatedUser: ModelPrice;
  };
  sweep: SweepFile;
}

export interface Estimate {
  /** The cloud models' share of `costUsd`. */
  cloudModelUsd: number;
  /** Every cloud call, the cloud models' included. */
  costUsd: number;
  dreamMissCount: number;
  hours: number;
  lines: string[];
}

/**
 * What one person sends in one setup. A conversation is counted at its
 * `maxTurns`, the most it can take, so the estimate runs high for the ones that
 * end sooner. Each turn has a Sage reply, graded as a reply, and a call to the
 * simulated user (the opening is written in advance, so it has none).
 */
function replyCount(
  counts: RunPlan["people"][number]["counts"],
  sweep: SweepFile
): { conversations: number; conversationTurns: number; replies: number } {
  const wants = (test: SweepFile["tests"][number]) =>
    sweep.tests.includes(test);
  const conversations = wants("conversations")
    ? counts.conversations * sweep.repeats
    : 0;
  const conversationTurns = wants("conversations")
    ? counts.conversationTurns * sweep.repeats
    : 0;
  const replies =
    (wants("facts") ? counts.chatRefs * sweep.repeats : 0) +
    (wants("openers") ? counts.openers * sweep.repeats : 0) +
    conversationTurns;
  return { conversations, conversationTurns, replies };
}

function dreamSeconds(group: PlanGroup, entries: number): number {
  return entries * ESTIMATE_DEFAULTS.dreamSecondsPerEntry[group.memory];
}

/** Running sums while the estimate walks the plan. */
interface Sums {
  /** Cloud calls, judge and simulated user together. */
  calls: number;
  chatSecs: number;
  dreamSecs: number;
  inputTokens: number;
  judgeUsd: number;
  missCount: number;
  /** Calls to the cloud models for Chat and Dream. */
  modelCalls: number;
  modelUsd: number;
  outputTokens: number;
  personSecs: number;
  simUsd: number;
}

interface CallTokens {
  cachedInputTokens?: number;
  inputTokens: number;
  outputTokens: number;
}

/** Adds `count` calls to `model` when it is a cloud model. A local model costs nothing. */
function addModelCalls(
  sums: Sums,
  input: EstimateInput,
  model: string,
  count: number,
  tokens: CallTokens
): void {
  if (!isCloudModel(model) || count === 0) {
    return;
  }
  const price = input.prices.cloudModels?.[model] ?? DEFAULT_PRICE;
  sums.modelCalls += count;
  sums.modelUsd += count * costUsd(price, tokens);
}

/** Adds `count` cloud calls of one kind: their tokens, and their cost at `price`. Returns the cost. */
function addCalls(
  sums: Sums,
  role: "judge" | "simulatedUser",
  count: number,
  price: ModelPrice,
  tokens: CallTokens
): number {
  const usd = count * costUsd(price, tokens);
  sums.calls += count;
  sums.inputTokens += count * tokens.inputTokens;
  sums.outputTokens += count * tokens.outputTokens;
  if (role === "judge") {
    sums.judgeUsd += usd;
  } else {
    sums.simUsd += usd;
  }
  return usd;
}

type Person = RunPlan["people"][number];

/** Dream, the person checks, and the judge's share of both, for one person under one snapshot. */
function addPersonPass(
  sums: Sums,
  input: EstimateInput,
  group: PlanGroup,
  person: Person
): void {
  const { dreamMisses, prices, sweep } = input;
  const wants = (test: SweepFile["tests"][number]) =>
    sweep.tests.includes(test);
  if (
    !person.empty &&
    dreamMisses.has(dreamMissKey(group.dreamKeyId, person.id))
  ) {
    sums.dreamSecs += dreamSeconds(group, person.counts.entries);
    sums.missCount += 1;
    addModelCalls(
      sums,
      input,
      group.summaryModel,
      person.counts.entries *
        ESTIMATE_DEFAULTS.cloudDreamCallsPerEntry[group.memory],
      ESTIMATE_TOKENS.cloudDreamCall
    );
  }
  if (wants("person")) {
    sums.personSecs +=
      ESTIMATE_DEFAULTS.personCheckSeconds * person.counts.personChecks;
    addCalls(
      sums,
      "judge",
      person.counts.summaryRefs,
      prices.judge,
      ESTIMATE_TOKENS.factJudge
    );
  }
  if (wants("dream-accuracy")) {
    addCalls(
      sums,
      "judge",
      person.counts.entries,
      prices.judge,
      ESTIMATE_TOKENS.dreamSourceJudge
    );
    sums.personSecs +=
      person.counts.entries * ESTIMATE_DEFAULTS.dreamAccuracySecondsPerSource;
  }
  // Only memory-on setups have memory. A page is graded only when Dream made
  // one, so counting every cast member runs high.
  if (wants("memory") && group.memory === "on" && !person.empty) {
    const calls = 2 + person.counts.castMembers;
    addCalls(sums, "judge", calls, prices.judge, ESTIMATE_TOKENS.memoryJudge);
    sums.personSecs +=
      calls * ESTIMATE_DEFAULTS.memorySecondsPerCall +
      person.counts.recallMessages * ESTIMATE_DEFAULTS.recallSecondsPerMessage;
  }
}

/** Chat replies, the judge's grading of them, and the simulated user, for one setup. */
function addSetupChat(
  sums: Sums,
  input: EstimateInput,
  setup: Setup,
  person: Person
): void {
  const { history, prices, sweep } = input;
  const { conversations, conversationTurns, replies } = replyCount(
    person.counts,
    sweep
  );
  const perReply =
    history.get(historyKey(setup.chatModel, setup.thinking)) ??
    ESTIMATE_DEFAULTS.replySeconds[setup.thinking === "off" ? "off" : "on"];
  sums.chatSecs +=
    replies * perReply +
    (conversationTurns - conversations) *
      ESTIMATE_DEFAULTS.simulatedUserSeconds;
  addModelCalls(
    sums,
    input,
    setup.chatModel,
    replies * ESTIMATE_DEFAULTS.cloudChatCallsPerReply,
    ESTIMATE_TOKENS.cloudChatCall
  );
  addCalls(sums, "judge", replies, prices.judge, ESTIMATE_TOKENS.replyJudge);
  addCalls(
    sums,
    "judge",
    conversations,
    prices.judge,
    ESTIMATE_TOKENS.conversationJudge
  );
  addCalls(
    sums,
    "simulatedUser",
    conversationTurns - conversations,
    prices.simulatedUser,
    ESTIMATE_TOKENS.simulatedUserTurn
  );
  addCalls(
    sums,
    "simulatedUser",
    conversations,
    prices.simulatedUser,
    ESTIMATE_TOKENS.simulatedUserRating
  );
}

export function estimateRun(input: EstimateInput): Estimate {
  const { plan } = input;
  const defaults = ESTIMATE_DEFAULTS;
  const sums: Sums = {
    calls: 0,
    chatSecs: 0,
    dreamSecs: 0,
    inputTokens: 0,
    judgeUsd: 0,
    missCount: 0,
    modelCalls: 0,
    modelUsd: 0,
    outputTokens: 0,
    personSecs: 0,
    simUsd: 0,
  };
  const check = {
    conversationItems: 0,
    dreamItems: 0,
    memoryItems: 0,
    replyItems: 0,
    ...input.judgeCheck,
  };
  const checkUsd =
    addCalls(
      sums,
      "judge",
      check.dreamItems,
      input.prices.judge,
      ESTIMATE_TOKENS.dreamSourceJudge
    ) +
    addCalls(
      sums,
      "judge",
      check.replyItems,
      input.prices.judge,
      ESTIMATE_TOKENS.replyJudge
    ) +
    addCalls(
      sums,
      "judge",
      check.conversationItems,
      input.prices.judge,
      ESTIMATE_TOKENS.conversationJudge
    ) +
    addCalls(
      sums,
      "judge",
      check.memoryItems,
      input.prices.judge,
      ESTIMATE_TOKENS.memoryJudge
    );
  const checkItems =
    check.dreamItems +
    check.replyItems +
    check.conversationItems +
    check.memoryItems;
  const checkSecs = checkItems * defaults.judgeCheckSecondsPerItem;
  for (const group of plan.groups) {
    for (const person of plan.people) {
      addPersonPass(sums, input, group, person);
      for (const prompt of group.prompts) {
        for (const setup of prompt.setups) {
          addSetupChat(sums, input, setup, person);
        }
      }
    }
  }

  const { stats } = plan;
  const fixedSecs =
    plan.memoryValues.length * defaults.buildMinutes * 60 +
    stats.sageStarts * defaults.sageStartSeconds +
    stats.eveDevStarts * defaults.eveStartSeconds +
    stats.modelLoads * defaults.modelLoadSeconds +
    defaults.gradeTailMinutes * 60;
  const totalSecs =
    fixedSecs + checkSecs + sums.dreamSecs + sums.personSecs + sums.chatSecs;
  const lines = [
    ...(checkItems === 0
      ? []
      : [
          `Judge check: ${checkItems} item${checkItems === 1 ? "" : "s"}, about ${(checkSecs / 60).toFixed(0)} min and $${checkUsd.toFixed(2)}`,
        ]),
    `Dream: ${sums.missCount} run${sums.missCount === 1 ? "" : "s"} the cache cannot answer, about ${(sums.dreamSecs / 3600).toFixed(1)} h`,
    `Person checks: about ${(sums.personSecs / 3600).toFixed(2)} h`,
    `Chat: about ${(sums.chatSecs / 3600).toFixed(1)} h of replies`,
    `Setup: about ${(fixedSecs / 3600).toFixed(1)} h for builds, ${stats.sageStarts} Sage starts, ${stats.eveDevStarts} Chat server starts, and about ${stats.modelLoads} model loads`,
    ...cloudLines(sums, input.sweep.cloud),
  ];
  return {
    cloudModelUsd: sums.modelUsd,
    costUsd: sums.judgeUsd + sums.simUsd + sums.modelUsd,
    dreamMissCount: sums.missCount,
    hours: totalSecs / 3600,
    lines,
  };
}

/** The judge's and the simulated user's line, then the cloud models' when the sweep names one. */
function cloudLines(sums: Sums, cloud: Cloud): string[] {
  const plural = (count: number): string => (count === 1 ? "" : "s");
  const onPlan = cloud === "claude";
  const lines = [
    onPlan
      ? `Cloud: Claude plan, about ${sums.calls} call${plural(sums.calls)} with ${millions(sums.inputTokens)} input and ${millions(sums.outputTokens)} output tokens. At API prices that is about $${sums.judgeUsd.toFixed(2)} for the judge and $${sums.simUsd.toFixed(2)} for the simulated user, not billed unless usage credits are on.`
      : `Cloud: about $${sums.judgeUsd.toFixed(2)} for the judge and $${sums.simUsd.toFixed(2)} for the simulated user`,
  ];
  if (sums.modelCalls > 0) {
    const calls = `about ${sums.modelCalls} call${plural(sums.modelCalls)} for Chat and Dream`;
    lines.push(
      onPlan
        ? `Cloud models: ${calls} on your Claude plan, about $${sums.modelUsd.toFixed(2)} at API prices`
        : `Cloud models: ${calls}, about $${sums.modelUsd.toFixed(2)}`
    );
  }
  return lines;
}

/** `12345678` as `12.3M`, and small counts as they are. */
function millions(tokens: number): string {
  return tokens >= 100_000
    ? `${(tokens / 1_000_000).toFixed(1)}M`
    : String(Math.round(tokens));
}

/** The line that warns a plan run about the plan's usage limit. */
export const PLAN_LIMIT_NOTE =
  "A long run may reach your plan's usage limit. The run then waits for it to reset.";

/**
 * With usage credits on, Claude Code goes on past the plan's limit at
 * pay-as-you-go prices, and its output does not say so. Only the account's
 * settings can stop it.
 */
export const USAGE_CREDITS_NOTE =
  "If usage credits are on at claude.ai/settings/usage, calls past your plan's limit are billed. Turn them off, or set a monthly spend limit, before a long run.";

export function formatEstimate(
  estimate: Estimate,
  options: {
    capUsd: number;
    /** Where the cloud calls go. Defaults to `gateway`. */
    cloud?: Cloud;
    defaultedPrices: readonly string[];
  }
): string[] {
  const onPlan = options.cloud === "claude";
  const out = [
    onPlan
      ? `Estimate: about ${estimate.hours.toFixed(1)} hours on your Claude plan, about $${estimate.costUsd.toFixed(2)} at API prices, not billed unless usage credits are on`
      : `Estimate: about ${estimate.hours.toFixed(1)} hours and $${estimate.costUsd.toFixed(2)}`,
    ...estimate.lines.map((line) => `  ${line}`),
  ];
  if (options.defaultedPrices.length > 0) {
    out.push(
      `  No gateway price for ${options.defaultedPrices.join(", ")}; the estimate uses default prices.`
    );
  }
  if (onPlan) {
    out.push(`  ${PLAN_LIMIT_NOTE}`, `  ${USAGE_CREDITS_NOTE}`);
  } else if (estimate.costUsd > options.capUsd) {
    out.push(
      estimate.cloudModelUsd > 0
        ? `  The estimate is over the $${options.capUsd} spending cap. Past the cap, the rest is marked "not graded", and the cloud models' Chat and Dream calls fail.`
        : `  The estimate is over the $${options.capUsd} spending cap. Past the cap, the rest is marked "not graded".`
    );
  }
  out.push(
    "  Times come from the last report for each chat model, else from defaults. Filters passed in ARGS are not applied."
  );
  return out;
}
