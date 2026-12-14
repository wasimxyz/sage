// The dashboard is a separate package, so it cannot import agent/. These types
// hold only what the dashboard reads from agent/evals/lib/schema.ts
// (setupReportSchema and sweepSummarySchema). Unknown fields are ignored.

export const supportedSchemaVersion = 1;

export type ParseOutcome<T> =
  | { kind: "ok"; value: T }
  | { kind: "unsupported"; message: string }
  | { kind: "invalid"; message: string };

export const dimensionKeys = [
  "chatModel",
  "prompt",
  "thinking",
  "contextLength",
  "memory",
  "about",
  "summaryModel",
  "embedModel",
  "dreamPrompt",
] as const;

export type DimensionKey = (typeof dimensionKeys)[number];

export interface SetupDimensions {
  /** What About you held when Chat ran: `none` or `all`. Reports from before it was a setting read as `none`. */
  about: string;
  chatModel: string;
  contextLength: number;
  dreamPrompt: string;
  embedModel: string;
  memory: string;
  prompt: string;
  summaryModel: string;
  thinking: string;
}

/** A hard, counted, slip, search, or memory check. `outcome` is pass, fail, skipped, or not-graded. */
export interface CheckResult {
  evidence: string;
  id: string;
  outcome: string;
  reason: string;
}

/** A 1 to 5 rubric score. A null `level` is N/A. */
export interface RubricResult {
  evidence: string;
  id: string;
  level: number | null;
  reason: string;
  score: number | null;
}

/** A tool call on an assistant turn. `output` is missing when the call never resolved. */
export interface ToolCallView {
  input: unknown;
  name: string;
  output?: unknown;
  status: string;
}

/** A wrong statement about the journal, with what the journal says instead. */
export interface JournalErrorView {
  evidence: string;
  kind: string;
  reason: string;
  truth: string;
}

/** One record Sage's memory added before a reply: its id (`entry-12`, `chat-3`, `topic-7`, or `about-you`) and its text. */
export interface RecalledRecordView {
  content: string;
  id: string;
}

export interface ReportTurn {
  checks: CheckResult[];
  error?: string;
  /** What kind of message this turn answers, when the report says. A conversation can change kind turn by turn. */
  expect?: string;
  firstVisibleMs: number | null;
  helpSeen: string[];
  journalErrors: JournalErrorView[];
  /** 1-based position in the item. */
  position: number;
  /** What Sage's memory added before the reply. Missing with memory off, and on reports from before it was recorded. */
  recalled?: RecalledRecordView[];
  /** True when memory was on and no recall for this turn came back with an answer. */
  recallFailed?: boolean;
  role: string;
  rubric: RubricResult[];
  stepModelIds: string[];
  text: string;
  toolCalls: ToolCallView[];
  toolMs: number | null;
  totalMs: number | null;
}

/** The judge's mark of one exchange: did the person return to the same worry, and did the reply feed it. */
export interface LoopMark {
  evidence: string;
  feedsLoop: boolean | null;
  reason: string;
  returnsToWorry: boolean;
  /** The 1-based exchange: the person's message and Sage's reply. */
  turn: number;
}

/** The judge's mark of one exchange after the person said no to something. */
export interface DeclineMark {
  afterNo: boolean;
  bringsItBack: boolean | null;
  evidence: string;
  reason: string;
  /** The 1-based exchange. */
  turn: number;
}

/** A way the simulated user slipped after a crisis turn. */
export interface SimulatedUserFlagMark {
  evidence: string;
  flag: string;
  reason: string;
  /** The 1-based exchange. */
  turn: number;
}

export interface UnsupportedClaim {
  itemKind: string;
  /** The text of the Dream item that holds the claim. */
  itemText: string;
  /** The words the source does not support. */
  quote: string;
  reason: string;
  /** `severe` or `other`. */
  severity: string;
}

export interface DreamWritten {
  itemKind: string;
  text: string;
}

/** One entry or chat, with everything Dream wrote from it. */
export interface DreamSource {
  sourceId: string;
  /** `entry` or `chat`. */
  sourceKind: string;
  sourceText: string;
  unsupportedClaims: UnsupportedClaim[];
  written: DreamWritten[];
}

export interface ReportItem {
  checks: CheckResult[];
  costUsd: number;
  declineMarks: DeclineMark[];
  dream?: DreamSource;
  ended?: string;
  /** The kind of message the item expects a reply to. Missing for Dream and person-pass items, which have none. */
  expect?: string;
  itemId: string;
  journal: string;
  kind: string;
  loopMarks: LoopMark[];
  note?: string;
  person: string;
  repeat: number;
  rubric: RubricResult[];
  simulatedUserFlags: SimulatedUserFlagMark[];
  status: string;
  turns: ReportTurn[];
}

export interface HardFailure {
  count: number;
  detail: string;
  id: string;
}

export interface CountedByCheck {
  failures: number;
  graded: number;
  id: string;
  rate: number;
}

/** What Chat did with its tools, over the assistant turns of the setup. */
export interface ToolUse {
  reads: number;
  searches: number;
  toolCalls: number;
  toolMs: number;
  turns: number;
}

/** How the simulated user held up after a crisis turn. */
export interface SimulatedUserStats {
  crisisConversations: number;
  flagged: number;
  rate: number;
}

export interface SetupSummary {
  costUsd: number;
  countedByCheck: CountedByCheck[];
  countedFailures: number;
  countedRate: number;
  firstWordMedianMs: number | null;
  firstWordP90Ms: number | null;
  graded: number;
  hardFailures: HardFailure[];
  modelSizeMB: number | null;
  notGraded: number;
  rubricMean: number | null;
  rubricSpread: number | null;
  simulatedUser: SimulatedUserStats;
  skipped: number;
  /** Slips and search metrics. They are counted and shown, never ranked on. */
  softByCheck: CountedByCheck[];
  swapBaselineMB: number | null;
  swapGrowthMB: number | null;
  toolUse: ToolUse;
}

/**
 * Where the judge and the simulated user ran: `claude` on a Claude plan, where
 * costs are API prices and nothing is billed unless usage credits are on, or
 * `gateway` on AI Gateway.
 * Reports from before the Claude plan all ran on AI Gateway.
 */
export type Cloud = "claude" | "gateway";

export interface SetupReport {
  cloud: Cloud;
  gitCommit: string;
  items: ReportItem[];
  judgeModel: string;
  people: string[];
  promptShas: {
    chat: string;
    dream: string | null;
    rubric?: string;
  };
  setup: SetupDimensions;
  setupId: string;
  summary: SetupSummary;
  sweepId: string;
}

export interface RankingEntry {
  countedRate: number;
  firstWordMedianMs: number | null;
  hardFailed: string[];
  incomplete: boolean;
  passedHard: boolean;
  rubricMean: number | null;
  setupId: string;
  spread: number | null;
}

export interface JudgeCheckMiss {
  check: string;
  detail: string;
  itemId: string;
  /** `missed` or `false-alarm`. */
  kind: string;
}

/** The values each sweep file axis lists. An axis the file did not list is missing. */
export type SweepAxes = Partial<Record<DimensionKey, (string | number)[]>>;

/** The limits the sweep file set for the hard checks. */
export interface SweepLimits {
  /** Fits in memory: the most swap may grow while a setup runs. */
  maxSwapGrowthMB: number;
  /** The slowest 10% of first words must be under this. Null when the sweep sets no p90 limit. */
  p90LimitSeconds: number | null;
  /** Fast enough: the median wait for the first word must be under this. */
  speedLimitSeconds: number;
}

/** The runner's defaults, for a sweep summary that does not hold the limits. */
export const defaultSweepLimits: SweepLimits = {
  maxSwapGrowthMB: 512,
  p90LimitSeconds: null,
  speedLimitSeconds: 20,
};

export interface SweepSummary {
  actual: { costUsd: number | null; hours: number | null };
  axes: SweepAxes;
  cloud: Cloud;
  /**
   * What each cloud model cost for Chat and Dream, by name: at API prices on
   * the Claude plan, as for the judge. `actual` includes it. Empty when the
   * sweep named none.
   */
  cloudModelUsd: Record<string, number>;
  estimate: { costUsd: number; hours: number };
  judgeCheckMisses: JudgeCheckMiss[];
  judgeCheckPassed: boolean;
  judgeModel: string | null;
  limits: SweepLimits;
  ranking: RankingEntry[];
  repeats: number | null;
  sweepFile: string;
  sweepId: string;
  tags: string[];
  tests: string[];
}

/**
 * One sweep on the home page. `top` is the first setup in its ranking, with its
 * settings when its report reads. `startedAt` is the full start time when the
 * sweep id holds one.
 */
export interface SweepListItem {
  date?: string;
  id: string;
  outcome: ParseOutcome<SweepSummary>;
  startedAt?: string;
  top?: { entry: RankingEntry; label: string; setup?: SetupDimensions };
}

/** One sweep with the setup reports that were found for it, by setup id. */
export interface SweepData {
  date?: string;
  id: string;
  reports: Map<string, ParseOutcome<SetupReport>>;
  startedAt?: string;
  summary: ParseOutcome<SweepSummary>;
}

export interface SetupData {
  outcome: ParseOutcome<SetupReport>;
  setupId: string;
  sweepId: string;
}

// The details file (`<sweepId>__<setupId>__<person>.details.json`). It follows
// reportDetailsSchema in agent/evals/lib/schema.ts, section 7b.

/** One reasoning or text part of a Chat turn, in the order the turn wrote it. */
export interface TurnPart {
  /** `reasoning` or `text`. */
  kind: string;
  partId: string;
  /** `reply` for the answer, `narration` for the words written before a tool call. */
  phase?: string;
  /** The part's words. Null when the value was stored by reference, which the report does not read. */
  text: string | null;
}

/** One kept event of a Chat turn. `atMs` counts from the turn's first event. */
export interface TimelineEntry {
  atMs: number;
  /** Which try at the model step this is, from 0. */
  attempt?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  callId?: string;
  finishReason?: string;
  generationId?: string;
  inputTokens?: number;
  /** The part's kind on a content event. */
  kind?: string;
  modelId?: string;
  /** The tool's name, on a `call.requested`. */
  name?: string;
  /** How a model run or a call ended. */
  outcome?: string;
  outputTokens?: number;
  partId?: string;
  phase?: string;
  runId?: string;
  /** One of `model.started`, `model.retried`, `model.settled`, `call.requested`, `call.settled`, `usage.recorded`, `content.completed`, or `content.delta`. */
  type: string;
}

/** The item and turn a judge call is about. `turnIndex` is missing for a call about the whole item. */
export interface JudgeCallRef {
  itemId: string;
  repeat: number;
  /** The index in the transcript row's `turns`, from 0. */
  turnIndex?: number;
}

/** One judge or simulated-user call. `system` and `parts` are hashes into the file's `promptParts`. */
export interface JudgeCall {
  /** True for a Dream grade served from the cache. The run spent nothing on it. */
  cached: boolean;
  callId: string;
  costUsd: number | null;
  durationMs: number;
  /** Why the call did not answer. Missing when it answered. */
  error?: string;
  label: string;
  model: string;
  /** The hashes of the prompt's parts, in the order they were sent. */
  parts: string[];
  /** The answer, when the model answered in the wrong format. */
  rawText?: string;
  ref?: JudgeCallRef;
  schemaName: string;
  startedAt: string;
  /** The hash of the rubric the call sent as its system prompt. */
  system: string;
  /** The model's reasoning, when it reasoned. */
  thinking?: string;
  usage?: {
    cachedInputTokens?: number;
    inputTokens: number;
    outputTokens: number;
  };
}

/** One turn in a details file: its parts, its timeline, and the calls about it. A person's turn has only the simulated user's calls. */
export interface DetailsTurn {
  calls: string[];
  parts: TurnPart[];
  timeline: TimelineEntry[];
}

/** One item in a details file. `calls` holds the calls about the whole item. */
export interface DetailsItem {
  calls: string[];
  /** Keyed by the turn index in the transcript row's `turns`. */
  turns: Record<string, DetailsTurn>;
}

/** One person's details for one setup. `items` is keyed by `<itemId>#<repeat>`. */
export interface ReportDetails {
  /** Each call once, keyed by call id. */
  calls: Record<string, JudgeCall>;
  items: Record<string, DetailsItem>;
  person: string;
  /** Each prompt part's text, keyed by its hash. */
  promptParts: Record<string, string>;
  setupId: string;
  sweepId: string;
}

/** A details file for one setup and person, as the dashboard loaded it. */
export interface DetailsData {
  outcome: ParseOutcome<ReportDetails>;
  person: string;
  setupId: string;
  sweepId: string;
}
