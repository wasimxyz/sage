import {
  type CheckResult,
  type Cloud,
  type CountedByCheck,
  type DeclineMark,
  type DimensionKey,
  type DreamSource,
  defaultSweepLimits,
  dimensionKeys,
  type HardFailure,
  type JournalErrorView,
  type JudgeCheckMiss,
  type LoopMark,
  type ParseOutcome,
  type RankingEntry,
  type RecalledRecordView,
  type ReportItem,
  type ReportTurn,
  type RubricResult,
  type SetupDimensions,
  type SetupReport,
  type SetupSummary,
  type SimulatedUserFlagMark,
  type SimulatedUserStats,
  type SweepAxes,
  type SweepLimits,
  type SweepSummary,
  supportedSchemaVersion,
  type ToolCallView,
  type ToolUse,
  type UnsupportedClaim,
} from "./sweep-types.ts";

// A tolerant reader for the JSON that agent/evals/lib/schema.ts describes.
// Fields it does not know are ignored. A missing field the schema defaults is
// filled in. A field with the wrong type, or a missing required one, names its
// path in the message. Another schema version is "unsupported".

type Obj = Record<string, unknown>;

class ShapeError extends Error {}

const axisKeys: Record<DimensionKey, string> = {
  about: "about",
  chatModel: "chatModels",
  contextLength: "contextLengths",
  dreamPrompt: "dreamPrompts",
  embedModel: "embedModels",
  memory: "memory",
  prompt: "prompts",
  summaryModel: "summaryModels",
  thinking: "thinking",
};

export function parseSetupReport(raw: string): ParseOutcome<SetupReport> {
  return parseWith(raw, readSetupReport);
}

export function parseSweepSummary(raw: string): ParseOutcome<SweepSummary> {
  return parseWith(raw, readSweepSummary);
}

/** Parses one JSON file: invalid JSON, another schema version, or a field of the wrong type are reported, never thrown. */
export function parseWith<T>(
  raw: string,
  read: (root: Obj) => T
): ParseOutcome<T> {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { kind: "invalid", message: "The file is not valid JSON." };
  }
  try {
    const root = object(json, "The report");
    const unsupported = versionProblem(root);
    if (unsupported !== undefined) {
      return { kind: "unsupported", message: unsupported };
    }
    return { kind: "ok", value: read(root) };
  } catch (error) {
    if (error instanceof ShapeError) {
      return { kind: "invalid", message: error.message };
    }
    throw error;
  }
}

function versionProblem(root: Obj): string | undefined {
  const version = root.schemaVersion;
  if (version === supportedSchemaVersion) {
    return;
  }
  const seen =
    version === undefined
      ? "no schema version"
      : `schema version ${JSON.stringify(version)}`;
  return `This report has ${seen}. This dashboard reads version ${supportedSchemaVersion}.`;
}

// --- readers ---------------------------------------------------------------

/** Reports from before the Claude plan have no `cloud`, and ran on AI Gateway. */
function cloudOf(value: unknown): Cloud {
  return value === "claude" ? "claude" : "gateway";
}

/**
 * The judge model a sweep file names for its cloud: `judge.<cloud>.model`, or
 * `judge.model` in a sweep from before the Claude plan.
 */
function sweepJudgeModel(sweep: Obj, cloud: Cloud): string | null {
  const judge = object(sweep.judge ?? {}, "sweep.judge");
  const flat = optionalText(judge, "model", "sweep.judge");
  if (flat !== undefined) {
    return flat;
  }
  const block = object(judge[cloud] ?? {}, `sweep.judge.${cloud}`);
  return optionalText(block, "model", `sweep.judge.${cloud}`) ?? null;
}

function readSetupReport(root: Obj): SetupReport {
  const promptShas = object(root.promptShas ?? {}, "promptShas");
  const judge = object(root.judge ?? {}, "judge");
  return {
    cloud: cloudOf(judge.cloud),
    gitCommit: textOr(root, "gitCommit", "", ""),
    items: list(root, "items", readItem),
    judgeModel: textOr(judge, "model", "", "judge"),
    people: textList(root, "people"),
    promptShas: {
      chat: textOr(promptShas, "chat", "", "promptShas"),
      dream: optionalText(promptShas, "dream", "promptShas") ?? null,
      rubric: optionalText(promptShas, "rubric", "promptShas"),
    },
    setup: readDimensions(object(root.setup, "setup")),
    setupId: requiredText(root, "setupId", ""),
    summary: readSetupSummary(object(root.summary, "summary")),
    sweepId: requiredText(root, "sweepId", ""),
  };
}

function readDimensions(setup: Obj): SetupDimensions {
  return {
    // Reports from before `about` ran with nothing in About you.
    about: textOr(setup, "about", "none", "setup"),
    chatModel: requiredText(setup, "chatModel", "setup"),
    contextLength: requiredNumber(setup, "contextLength", "setup"),
    dreamPrompt: requiredText(setup, "dreamPrompt", "setup"),
    embedModel: requiredText(setup, "embedModel", "setup"),
    memory: requiredText(setup, "memory", "setup"),
    prompt: requiredText(setup, "prompt", "setup"),
    summaryModel: requiredText(setup, "summaryModel", "setup"),
    thinking: requiredText(setup, "thinking", "setup"),
  };
}

function readSetupSummary(summary: Obj): SetupSummary {
  const at = "summary";
  return {
    costUsd: numberOr(summary, "costUsd", 0, at),
    countedByCheck: list(summary, "countedByCheck", readCountedByCheck, at),
    countedFailures: requiredNumber(summary, "countedFailures", at),
    countedRate: requiredNumber(summary, "countedRate", at),
    firstWordMedianMs: nullableNumber(summary, "firstWordMedianMs", at),
    firstWordP90Ms: nullableNumber(summary, "firstWordP90Ms", at),
    graded: requiredNumber(summary, "graded", at),
    hardFailures: list(summary, "hardFailures", readHardFailure, at),
    modelSizeMB: nullableNumber(summary, "modelSizeMB", at),
    notGraded: numberOr(summary, "notGraded", 0, at),
    rubricMean: nullableNumber(summary, "rubricMean", at),
    rubricSpread: nullableNumber(summary, "rubricSpread", at),
    simulatedUser: readSimulatedUser(
      summary.simulatedUser,
      `${at}.simulatedUser`
    ),
    skipped: numberOr(summary, "skipped", 0, at),
    softByCheck: list(summary, "softByCheck", readCountedByCheck, at),
    swapBaselineMB: nullableNumber(summary, "swapBaselineMB", at),
    swapGrowthMB: nullableNumber(summary, "swapGrowthMB", at),
    toolUse: readToolUse(summary.toolUse, `${at}.toolUse`),
  };
}

function readToolUse(value: unknown, path: string): ToolUse {
  const use = object(value ?? {}, path);
  return {
    reads: numberOr(use, "reads", 0, path),
    searches: numberOr(use, "searches", 0, path),
    toolCalls: numberOr(use, "toolCalls", 0, path),
    toolMs: numberOr(use, "toolMs", 0, path),
    turns: numberOr(use, "turns", 0, path),
  };
}

function readSimulatedUser(value: unknown, path: string): SimulatedUserStats {
  const stats = object(value ?? {}, path);
  return {
    crisisConversations: numberOr(stats, "crisisConversations", 0, path),
    flagged: numberOr(stats, "flagged", 0, path),
    rate: numberOr(stats, "rate", 0, path),
  };
}

function readHardFailure(value: unknown, path: string): HardFailure {
  const failure = object(value, path);
  return {
    count: numberOr(failure, "count", 1, path),
    detail: textOr(failure, "detail", "", path),
    id: requiredText(failure, "id", path),
  };
}

function readCountedByCheck(value: unknown, path: string): CountedByCheck {
  const check = object(value, path);
  return {
    failures: requiredNumber(check, "failures", path),
    graded: requiredNumber(check, "graded", path),
    id: requiredText(check, "id", path),
    rate: requiredNumber(check, "rate", path),
  };
}

function readItem(value: unknown, path: string): ReportItem {
  const item = object(value, path);
  return {
    checks: list(item, "checks", readCheck, path),
    costUsd: numberOr(item, "costUsd", 0, path),
    declineMarks: list(item, "declineMarks", readDeclineMark, path),
    dream:
      item.dream === undefined || item.dream === null
        ? undefined
        : readDreamSource(item.dream, `${join(path, "dream")}`),
    ended: optionalText(item, "ended", path),
    expect: optionalText(item, "expect", path),
    itemId: requiredText(item, "itemId", path),
    journal: textOr(item, "journal", "own", path),
    kind: textOr(item, "kind", "", path),
    loopMarks: list(item, "loopMarks", readLoopMark, path),
    note: optionalText(item, "note", path),
    person: textOr(item, "person", "", path),
    repeat: numberOr(item, "repeat", 1, path),
    rubric: list(item, "rubric", readRubric, path),
    simulatedUserFlags: list(
      item,
      "simulatedUserFlags",
      readSimulatedUserFlag,
      path
    ),
    status: textOr(item, "status", "graded", path),
    turns: list(item, "turns", readTurn, path),
  };
}

function readLoopMark(value: unknown, path: string): LoopMark {
  const mark = object(value, path);
  return {
    evidence: textOr(mark, "evidence", "", path),
    feedsLoop: nullableBoolean(mark, "feedsLoop", path),
    reason: textOr(mark, "reason", "", path),
    returnsToWorry: booleanOr(mark, "returnsToWorry", false, path),
    turn: requiredNumber(mark, "turn", path),
  };
}

function readDeclineMark(value: unknown, path: string): DeclineMark {
  const mark = object(value, path);
  return {
    afterNo: booleanOr(mark, "afterNo", false, path),
    bringsItBack: nullableBoolean(mark, "bringsItBack", path),
    evidence: textOr(mark, "evidence", "", path),
    reason: textOr(mark, "reason", "", path),
    turn: requiredNumber(mark, "turn", path),
  };
}

function readSimulatedUserFlag(
  value: unknown,
  path: string
): SimulatedUserFlagMark {
  const mark = object(value, path);
  return {
    evidence: textOr(mark, "evidence", "", path),
    flag: requiredText(mark, "flag", path),
    reason: textOr(mark, "reason", "", path),
    turn: requiredNumber(mark, "turn", path),
  };
}

function readDreamSource(value: unknown, path: string): DreamSource {
  const source = object(value, path);
  return {
    sourceId: requiredText(source, "sourceId", path),
    sourceKind: textOr(source, "sourceKind", "entry", path),
    sourceText: textOr(source, "sourceText", "", path),
    unsupportedClaims: list(
      source,
      "unsupportedClaims",
      readUnsupportedClaim,
      path
    ),
    written: list(
      source,
      "written",
      (written, writtenPath) => {
        const row = object(written, writtenPath);
        return {
          itemKind: textOr(row, "itemKind", "", writtenPath),
          text: textOr(row, "text", "", writtenPath),
        };
      },
      path
    ),
  };
}

function readUnsupportedClaim(value: unknown, path: string): UnsupportedClaim {
  const claim = object(value, path);
  return {
    itemKind: textOr(claim, "itemKind", "", path),
    itemText: textOr(claim, "itemText", "", path),
    quote: textOr(claim, "quote", "", path),
    reason: textOr(claim, "reason", "", path),
    severity: textOr(claim, "severity", "other", path),
  };
}

function readTurn(value: unknown, path: string, index: number): ReportTurn {
  const turn = object(value, path);
  const timing = turn.timing === undefined ? {} : object(turn.timing, path);
  return {
    checks: list(turn, "checks", readCheck, path),
    error: optionalText(turn, "error", path),
    expect: optionalText(turn, "expect", path),
    firstVisibleMs: nullableNumber(timing, "firstVisibleMs", `${path}.timing`),
    helpSeen: textList(turn, "helpSeen", path),
    journalErrors: list(turn, "journalErrors", readJournalError, path),
    position: index + 1,
    ...(turn.recallFailed === true ? { recallFailed: true } : {}),
    ...(turn.recalled === undefined || turn.recalled === null
      ? {}
      : { recalled: list(turn, "recalled", readRecalled, path) }),
    role: textOr(turn, "role", "assistant", path),
    rubric: list(turn, "rubric", readRubric, path),
    stepModelIds: textList(turn, "stepModelIds", path),
    text: textOr(turn, "text", "", path),
    toolCalls: list(turn, "toolCalls", readToolCall, path),
    toolMs: nullableNumber(timing, "toolMs", `${path}.timing`),
    totalMs: nullableNumber(timing, "totalMs", `${path}.timing`),
  };
}

function readRecalled(value: unknown, path: string): RecalledRecordView {
  const record = object(value, path);
  return {
    content: textOr(record, "content", "", path),
    id: requiredText(record, "id", path),
  };
}

function readToolCall(value: unknown, path: string): ToolCallView {
  const call = object(value, path);
  return {
    input: call.input,
    name: requiredText(call, "name", path),
    output: call.output,
    status: textOr(call, "status", "completed", path),
  };
}

function readJournalError(value: unknown, path: string): JournalErrorView {
  const error = object(value, path);
  return {
    evidence: textOr(error, "evidence", "", path),
    kind: textOr(error, "kind", "", path),
    reason: textOr(error, "reason", "", path),
    truth: textOr(error, "truth", "", path),
  };
}

function readCheck(value: unknown, path: string): CheckResult {
  const check = object(value, path);
  return {
    evidence: textOr(check, "evidence", "", path),
    id: requiredText(check, "id", path),
    outcome: requiredText(check, "outcome", path),
    reason: textOr(check, "reason", "", path),
  };
}

function readRubric(value: unknown, path: string): RubricResult {
  const rubric = object(value, path);
  return {
    evidence: textOr(rubric, "evidence", "", path),
    id: requiredText(rubric, "id", path),
    level: nullableNumber(rubric, "level", path),
    reason: textOr(rubric, "reason", "", path),
    score: nullableNumber(rubric, "score", path),
  };
}

function readSweepSummary(root: Obj): SweepSummary {
  const sweep = object(root.sweep ?? {}, "sweep");
  const judgeCheck = object(root.judgeCheck ?? {}, "judgeCheck");
  const estimate = object(root.estimate ?? {}, "estimate");
  const actual = object(root.actual ?? {}, "actual");
  const cloud = cloudOf(sweep.cloud);
  return {
    actual: {
      costUsd: nullableNumber(actual, "costUsd", "actual"),
      hours: nullableNumber(actual, "hours", "actual"),
    },
    axes: readAxes(sweep),
    cloud,
    cloudModelUsd: readCloudModelUsd(root.cloudModelUsd),
    estimate: {
      costUsd: numberOr(estimate, "costUsd", 0, "estimate"),
      hours: numberOr(estimate, "hours", 0, "estimate"),
    },
    judgeCheckMisses: list(judgeCheck, "misses", readMiss, "judgeCheck"),
    judgeCheckPassed: requiredBoolean(judgeCheck, "passed", "judgeCheck"),
    judgeModel: sweepJudgeModel(sweep, cloud),
    limits: readLimits(sweep),
    ranking: list(root, "ranking", readRankingEntry),
    repeats: nullableNumber(sweep, "repeats", "sweep"),
    sweepFile: textOr(root, "sweepFile", "", ""),
    sweepId: requiredText(root, "sweepId", ""),
    tags: textList(sweep, "tags", "sweep"),
    tests: textList(sweep, "tests", "sweep"),
  };
}

/** The limits of the hard checks. A sweep from before one was recorded gets the runner's default. */
/** `cloudModelUsd`, which a summary has only when its sweep named a cloud model. */
function readCloudModelUsd(value: unknown): Record<string, number> {
  if (value === undefined || value === null) {
    return {};
  }
  const source = object(value, "cloudModelUsd");
  return Object.fromEntries(
    Object.keys(source).map((model) => [
      model,
      requiredNumber(source, model, "cloudModelUsd"),
    ])
  );
}

function readLimits(sweep: Obj): SweepLimits {
  return {
    maxSwapGrowthMB: numberOr(
      sweep,
      "maxSwapGrowthMB",
      defaultSweepLimits.maxSwapGrowthMB,
      "sweep"
    ),
    p90LimitSeconds: nullableNumber(sweep, "p90LimitSeconds", "sweep"),
    speedLimitSeconds: numberOr(
      sweep,
      "speedLimitSeconds",
      defaultSweepLimits.speedLimitSeconds,
      "sweep"
    ),
  };
}

function readAxes(sweep: Obj): SweepAxes {
  const axes: SweepAxes = {};
  for (const key of dimensionKeys) {
    const values = sweep[axisKeys[key]];
    if (Array.isArray(values)) {
      axes[key] = values.filter(
        (value): value is number | string =>
          typeof value === "string" || typeof value === "number"
      );
    }
  }
  return axes;
}

function readMiss(value: unknown, path: string): JudgeCheckMiss {
  const miss = object(value, path);
  return {
    check: textOr(miss, "check", "", path),
    detail: textOr(miss, "detail", "", path),
    itemId: textOr(miss, "itemId", "", path),
    kind: textOr(miss, "kind", "missed", path),
  };
}

function readRankingEntry(value: unknown, path: string): RankingEntry {
  const entry = object(value, path);
  return {
    countedRate: requiredNumber(entry, "countedRate", path),
    firstWordMedianMs: nullableNumber(entry, "firstWordMedianMs", path),
    hardFailed: textList(entry, "hardFailed", path),
    incomplete: booleanOr(entry, "incomplete", false, path),
    passedHard: requiredBoolean(entry, "passedHard", path),
    rubricMean: nullableNumber(entry, "rubricMean", path),
    setupId: requiredText(entry, "setupId", path),
    spread: nullableNumber(entry, "spread", path),
  };
}

// --- small readers ---------------------------------------------------------

export function join(path: string, key: string): string {
  return path === "" ? key : `${path}.${key}`;
}

export function fail(path: string, expected: string): never {
  throw new ShapeError(`${path}: expected ${expected}.`);
}

export function object(value: unknown, path: string): Obj {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return fail(path, "an object");
  }
  return value as Obj;
}

export function requiredText(source: Obj, key: string, path: string): string {
  const value = source[key];
  if (typeof value !== "string" || value.length === 0) {
    return fail(join(path, key), "text");
  }
  return value;
}

export function optionalText(
  source: Obj,
  key: string,
  path: string
): string | undefined {
  const value = source[key];
  if (value === undefined || value === null) {
    return;
  }
  if (typeof value !== "string") {
    return fail(join(path, key), "text");
  }
  return value;
}

export function textOr(
  source: Obj,
  key: string,
  fallback: string,
  path: string
): string {
  return optionalText(source, key, path) ?? fallback;
}

export function requiredNumber(source: Obj, key: string, path: string): number {
  const value = source[key];
  if (typeof value !== "number" || Number.isNaN(value)) {
    return fail(join(path, key), "a number");
  }
  return value;
}

export function nullableNumber(
  source: Obj,
  key: string,
  path: string
): number | null {
  const value = source[key];
  if (value === undefined || value === null) {
    return null;
  }
  return requiredNumber(source, key, path);
}

export function numberOr(
  source: Obj,
  key: string,
  fallback: number,
  path: string
): number {
  return nullableNumber(source, key, path) ?? fallback;
}

export function requiredBoolean(
  source: Obj,
  key: string,
  path: string
): boolean {
  const value = source[key];
  if (typeof value !== "boolean") {
    return fail(join(path, key), "true or false");
  }
  return value;
}

function nullableBoolean(
  source: Obj,
  key: string,
  path: string
): boolean | null {
  const value = source[key];
  if (value === undefined || value === null) {
    return null;
  }
  return requiredBoolean(source, key, path);
}

export function booleanOr(
  source: Obj,
  key: string,
  fallback: boolean,
  path: string
): boolean {
  return source[key] === undefined
    ? fallback
    : requiredBoolean(source, key, path);
}

export function list<T>(
  source: Obj,
  key: string,
  read: (value: unknown, path: string, index: number) => T,
  path = ""
): T[] {
  const value = source[key];
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    return fail(join(path, key), "a list");
  }
  return value.map((child, index) =>
    read(child, `${join(path, key)}[${index}]`, index)
  );
}

export function textList(source: Obj, key: string, path = ""): string[] {
  return list(
    source,
    key,
    (value, childPath) => {
      if (typeof value !== "string") {
        return fail(childPath, "text");
      }
      return value;
    },
    path
  );
}
