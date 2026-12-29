// `make eval`: runs a sweep file.
//
//   node --experimental-strip-types agent/scripts/eval/run.ts [--sweep <name>] [--dry-run] [--yes] [eve filters]
//
// Replaces scripts/eval-run.sh. The run goes in stages: plan, check the
// simulated user (when the sweep runs conversations), check the Chat prompts
// and the grade target, check the models and print the estimate, ask, pull,
// build, run, and write the reports. `--dry-run` stops after the estimate.

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

import {
  cachedDreamEntry,
  evalCacheDir,
  evalCacheEnabled,
  readDreamPrompts,
} from "../../evals/lib/cache.ts";
import { describeCalibration } from "../../evals/lib/calibration.ts";
import {
  clearPlanLimit,
  type PlanLimit,
  planLimitReached,
  planRetryAt,
  waitUntil,
} from "../../evals/lib/claude-plan.ts";
import { cloudGatewayId, isCloudModel } from "../../evals/lib/cloud-models.ts";
import {
  evalContentRoot,
  hasEvalContent,
  missingContentMessage,
} from "../../evals/lib/content.ts";
import {
  describeHeadToHead,
  type HeadToHeadPlan,
} from "../../evals/lib/head-to-head.ts";
import { apiPriceId, priceCacheFile } from "../../evals/lib/prices.ts";
import {
  activeJudge,
  activeSimulatedUser,
  dreamKeyId,
  type JudgeSettings,
  type Memory,
  type ReportDetails,
  type Setup,
  type SetupReport,
  type SweepFile,
  type SweepSummary,
  setupId as setupIdOf,
  sweepSummarySchema,
} from "../../evals/lib/schema.ts";
import {
  calibrationInputs,
  calibrationReportOf,
  readCalibration,
  writeCalibrationReport,
} from "./calibration-run.ts";
import { CliError, type CliOptions, parseCli, USAGE } from "./cli.ts";
import {
  claudeProblem,
  DEFAULT_PRICE,
  DEFAULT_SIMULATED_USER_PRICE,
  loadPriceBook,
  simulatedUserProblem,
  spentUsd,
} from "./cloud.ts";
import {
  type CloudStandIn,
  gatewayLanguageModel,
  STANDIN_LOG_NAME,
  standInSpend,
  startCloudStandIn,
} from "./cloud-standin.ts";
import { collectSetupData } from "./collect.ts";
import {
  type DigestLookup,
  dreamKeyFor,
  dreamPromptProblems,
  needsDream,
  snapshotDigests,
} from "./dream.ts";
import {
  gatewayCredentials,
  loadEvalEnv,
  uploadEnv,
  withoutSecrets,
} from "./env.ts";
import {
  dreamMissKey,
  type Estimate,
  estimateRun,
  formatEstimate,
  loadTimingHistory,
  PLAN_LIMIT_NOTE,
  USAGE_CREDITS_NOTE,
} from "./estimate.ts";
import { EVAL_TODAY, type EveServer, startEveServer } from "./eve.ts";
import {
  describePlan as describeHeadToHeadPlan,
  headToHeadPreflight,
  headToHeadSummaryOf,
  mergeHeadToHead,
  readHeadToHead,
} from "./head-to-head-run.ts";
import {
  type JudgeCheckDeps,
  type JudgeCheckResult,
  type JudgeCheckRun,
  judgeCheckSize,
  runJudgeCheck,
} from "./judge-check.ts";
import { readSwapReading } from "./memory-pressure.ts";
import {
  checkModels,
  fetchPinnedOllama,
  freeOllamaHost,
  type ModelCheck,
  OLLAMA_HOST,
  ollamaApiBase,
  type PullServer,
  pullModel,
  startPullServer,
} from "./ollama.ts";
import {
  buildOverlay,
  buildTargetRoot,
  liveToolNames,
  type Overlay,
  removeLeftoverOverlayRoots,
  removeOverlayRoots,
  sha12,
  verifyRoot,
} from "./overlay.ts";
import { credentialsFrom, JobPool, MAX_GRADE_PROCESSES } from "./passes.ts";
import {
  dataProblems,
  type LoadedPerson,
  loadAllPeople,
  selectPeople,
} from "./people.ts";
import {
  buildPlan,
  describePlan,
  distinct,
  needsChat,
  type ResolvedTests,
  type RunPlan,
  resolveTests,
  runsConversations,
  standaloneTest,
} from "./plan.ts";
import { captureCommand, killAllTracked, terminateAllTracked } from "./proc.ts";
import {
  assembleDetails,
  assembleSetupReport,
  assembleSweepSummary,
  describeRanking,
  writeReports,
} from "./report.ts";
import {
  createProgress,
  describeCutShort,
  describeResume,
  doneCounts,
  PLAN_FILE,
  type PlanFile,
  type Progress,
  planFileFor,
  ResumeError,
  readPlanFile,
  type Step,
  stepsCutShortByPlanLimit,
  sweepHash,
  writePlanFile,
} from "./resume.ts";
import { buildSage, removeBuilds, removeLeftoverBuilds } from "./sage.ts";
import {
  estimateCalibration,
  estimateHeadToHead,
  estimateJudgeCheck,
  runStandalone,
  type StandaloneEstimate,
  unwrittenReason,
} from "./standalone.ts";
import {
  claimRunDir,
  type LoadedSweep,
  loadSweep,
  resolvedSweepJson,
} from "./sweep.ts";
import { type RunContext, runPersonUnit } from "./unit.ts";

const trailingSlashPattern = /\/$/u;
const agentDir = fileURLToPath(new URL("../..", import.meta.url)).replace(
  trailingSlashPattern,
  ""
);
const root = dirname(agentDir);
const runsDir = join(agentDir, "evals", ".runs");
const reportsRoot = join(agentDir, "evals", "reports");

/** How long the children get to stop on the first Ctrl-C before they are ended. */
const SIGNAL_GRACE_MS = 5000;

function log(message: string): void {
  console.log(message);
}

function heading(message: string): void {
  console.log(`\n== ${message}`);
}

function statusLine(label: string, items: readonly string[]): void {
  if (items.length > 0) {
    log(`${label}: ${items.join(", ")}`);
  }
}

/**
 * What to throw for an error caught around a step that has known, readable
 * problems. A `Stop` and a `ResumeError` end the run with their message. Any
 * other error is a readable problem only when the step says so (`anyError`),
 * as the reading of a sample or a finished sweep does. Otherwise it is a bug
 * and goes on unchanged.
 */
function stopFrom(error: unknown, anyError: boolean): unknown {
  if (error instanceof Stop) {
    return error;
  }
  if (error instanceof ResumeError || (anyError && error instanceof Error)) {
    return new Stop(error.message, 2, { cause: error });
  }
  return error;
}

/** Ends the run with a message and an exit code. Thrown from any stage. */
class Stop extends Error {
  readonly exitCode: number;

  constructor(message: string, exitCode = 1, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "Stop";
    this.exitCode = exitCode;
  }
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/** The short commit of a checkout, with `+dirty` when it has changes. "unknown" when it is not one. */
async function gitCommit(cwd: string = root): Promise<string> {
  const env = withoutSecrets();
  const head = await captureCommand("git", ["rev-parse", "--short", "HEAD"], {
    cwd,
    env,
  });
  if (head.code !== 0) {
    return "unknown";
  }
  const status = await captureCommand("git", ["status", "--porcelain"], {
    cwd,
    env,
  });
  const dirty = status.code === 0 && status.stdout.trim().length > 0;
  return `${head.stdout.trim()}${dirty ? "+dirty" : ""}`;
}

/**
 * The eval content's commit, as `gitCommit` gives it. "unknown" when the
 * content folder is not a checkout of its own, so a copied folder inside Sage
 * never reports Sage's commit.
 */
async function contentCommit(): Promise<string> {
  const content = evalContentRoot();
  if (!existsSync(content)) {
    return "unknown";
  }
  const top = await captureCommand("git", ["rev-parse", "--show-toplevel"], {
    cwd: content,
    env: withoutSecrets(),
  });
  if (
    top.code !== 0 ||
    realpathSync(top.stdout.trim()) !== realpathSync(content)
  ) {
    return "unknown";
  }
  return await gitCommit(content);
}

async function ask(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(question);
    return ["y", "yes"].includes(answer.trim().toLowerCase());
  } finally {
    rl.close();
  }
}

/** The models the setups use, by role. With no Chat in the sweep, no chat model is used. */
function modelRoles(setups: readonly Setup[], chat = true) {
  return {
    chat: chat ? distinct(setups, "chatModel") : [],
    embed: distinct(setups, "embedModel"),
    summary: distinct(setups, "summaryModel"),
  };
}

/** Every model the setups use, once each. */
function modelsOf(setups: readonly Setup[], chat = true): string[] {
  const roles = modelRoles(setups, chat);
  return [...new Set([...roles.summary, ...roles.embed, ...roles.chat])];
}

/**
 * Runs a model that cannot think with Thinking off, so a think-on sweep still
 * covers it. When the sweep also lists `off`, the two setups are the same, and
 * the setup is kept once, in its first place.
 */
export function thinkingOffWhereImpossible(
  setups: readonly Setup[],
  cannotThink: ReadonlySet<string>
): Setup[] {
  const kept = new Map<string, Setup>();
  for (const setup of setups) {
    const runs: Setup =
      setup.thinking === "on" && cannotThink.has(setup.chatModel)
        ? { ...setup, thinking: "off" }
        : setup;
    const id = setupIdOf(runs);
    if (!kept.has(id)) {
      kept.set(id, runs);
    }
  }
  return [...kept.values()];
}

function promptShasFor(
  setup: Setup,
  overlays: ReadonlyMap<string, Overlay>
): SetupReport["promptShas"] {
  const dream = readDreamPrompts(evalContentRoot(), setup.dreamPrompt);
  return {
    chat: overlays.get(setup.prompt)?.promptSha ?? "unknown",
    dream:
      dream === null
        ? null
        : sha12(
            Object.keys(dream)
              .sort()
              .map((file) => `${file}\0${dream[file]}`)
              .join("\0")
          ),
  };
}

/**
 * The person pass runs once per Dream snapshot, and every setup that shares the
 * snapshot reports it. Its judge cost is split among them.
 */
function personShareOf(plan: RunPlan, setup: Setup): number {
  const key = dreamKeyId(setup);
  const group = plan.groups.find((candidate) => candidate.dreamKeyId === key);
  const count =
    group?.prompts.reduce((sum, prompt) => sum + prompt.setups.length, 0) ?? 1;
  return 1 / Math.max(1, count);
}

// ---------------------------------------------------------------------------
// Stages
// ---------------------------------------------------------------------------

interface Planned {
  loaded: LoadedSweep;
  peopleById: Map<string, LoadedPerson>;
  plan: RunPlan;
  resolved: ResolvedTests;
  selected: LoadedPerson[];
  setups: Setup[];
}

/** Reads the people and works out what would run. */
async function planSweep(
  options: CliOptions,
  loaded: LoadedSweep
): Promise<Planned> {
  const { sweep } = loaded;
  statusLine("Model lists replaced from the environment", loaded.overrides);

  const everyone = await loadAllPeople();
  const problems = dataProblems(everyone, EVAL_TODAY);
  if (problems.length > 0) {
    throw new Stop(`The eval data has problems:\n  ${problems.join("\n  ")}`);
  }
  // Openers and conversations marked alsoEmpty run on the empty journal, which
  // is new-user's Sage, so a sweep that sends them covers new-user when it
  // needs to. People the sweep excludes by tag (long-history is tagged long)
  // are left out, and so are their alsoEmpty items.
  const selected = selectPeople(everyone, sweep.tags, {
    conversations: sweep.tests.includes("conversations"),
    excludeTags: sweep.excludeTags,
    onlyOpenersWithNeeds: sweep.onlyOpenersWithNeeds,
    openers: sweep.tests.includes("openers"),
  });
  if (selected.length === 0) {
    throw new Stop(
      `No person matches the sweep's tags (${sweep.tags.join(", ")}).`,
      2
    );
  }
  const promptProblems = dreamPromptProblems(
    evalContentRoot(),
    sweep.dreamPrompts
  );
  if (promptProblems.length > 0) {
    throw new Stop(
      `The sweep's Dream prompts have problems:\n  ${promptProblems.join("\n  ")}`,
      2
    );
  }
  const resolved = resolveTests(sweep.tests, join(agentDir, "evals"));
  statusLine("Eval files that do not exist yet", resolved.missing);
  const prefixCount = Object.values(resolved.prefixes).reduce(
    (sum, list) => sum + list.length,
    0
  );
  if (prefixCount === 0) {
    const message = `No eval files match the tests (${sweep.tests.join(", ")}).`;
    if (!options.dryRun) {
      throw new Stop(message, 2);
    }
    log(`${message} A real run would stop here.`);
  }
  const { setups } = loaded;
  const plan = buildPlan(setups, selected, sweep, {
    chat: needsChat(resolved.prefixes),
  });
  for (const line of describePlan(plan)) {
    log(line);
  }
  return {
    loaded,
    peopleById: new Map(selected.map((person) => [person.id, person])),
    plan,
    resolved,
    selected,
    setups,
  };
}

interface Roots {
  overlays: Map<string, Overlay>;
  targetRoot: string;
}

/**
 * Builds each Chat prompt overlay and the stub target, and checks each with
 * `eve info`. A sweep with no Chat has no overlays.
 */
async function prepareRoots(
  setups: readonly Setup[],
  chat: boolean
): Promise<Roots> {
  const overlays = new Map<string, Overlay>();
  const tools = liveToolNames(agentDir);
  for (const prompt of chat ? distinct(setups, "prompt") : []) {
    const overlay = buildOverlay(agentDir, prompt);
    // biome-ignore lint/performance/noAwaitInLoops: eve checks one root at a time.
    await verifyRoot(agentDir, overlay.root, tools);
    overlays.set(prompt, overlay);
    log(`Chat prompt ${prompt}: ${overlay.root} (sha ${overlay.promptSha})`);
  }
  const targetRoot = buildTargetRoot(agentDir);
  await verifyRoot(agentDir, targetRoot, null);
  log(`Grade target: ${targetRoot}`);
  return { overlays, targetRoot };
}

interface Cleanup {
  /** Saves how long the run has taken, for a later `--resume`. Set once the run folder exists. */
  elapsed: (() => void) | null;
  eveStub: EveServer | null;
  pull: PullServer | null;
  /** The cloud stand-in, when a setup names a cloud model. */
  standIn: CloudStandIn | null;
}

export interface OllamaCheck {
  bin: string;
  check: ModelCheck;
  digests: DigestLookup;
  /** Where the checks went: the cloud stand-in when there is one, or else `OLLAMA_HOST`. */
  host?: string;
}

/** The cloud models the setups name, once each. */
function cloudModelsOf(setups: readonly Setup[], chat: boolean): string[] {
  return modelsOf(setups, chat).filter(isCloudModel);
}

/**
 * Starts the cloud stand-in in front of the pull server. Its calls go where
 * the sweep's `cloud` says, as the judge's do: `claude -p` on the Claude plan,
 * or AI Gateway under the sweep's spending cap.
 */
async function startStandIn(
  models: readonly string[],
  backendHost: string,
  run: { runDir: string; sweep: SweepFile; sweepId: string }
): Promise<CloudStandIn> {
  const book = await loadPriceBook(
    models.map((model) => ({
      fallback: DEFAULT_PRICE,
      id: cloudGatewayId(model),
    })),
    priceCacheFile(run.runDir)
  );
  return await startCloudStandIn({
    backendHost,
    capUsd: run.sweep.spendingCapUsd,
    cloud: run.sweep.cloud,
    ...(run.sweep.cloud === "gateway"
      ? { languageModel: gatewayLanguageModel(gatewayCredentials()) }
      : {}),
    logFile: join(run.runDir, STANDIN_LOG_NAME),
    models,
    prices: Object.fromEntries(
      models.map((model) => [
        model,
        book.prices[cloudGatewayId(model)] ?? DEFAULT_PRICE,
      ])
    ),
    runDir: run.runDir,
    sweepId: run.sweepId,
  });
}

/**
 * Starts the pull server, and the cloud stand-in in front of it when a setup
 * names a cloud model. Then reads what Ollama has: capabilities and digests.
 * With the stand-in, every check goes through it, so a cloud model counts as
 * pulled.
 */
async function inspectModels(
  cleanup: Cleanup,
  setups: readonly Setup[],
  dryRun: boolean,
  chat: boolean,
  run: { runDir: string; sweep: SweepFile; sweepId: string }
): Promise<OllamaCheck> {
  const bin = await fetchPinnedOllama(root);
  const cloudModels = cloudModelsOf(setups, chat);
  // With the stand-in, no Sage has to bind the port after this server, so a
  // free one keeps the sweep clear of `make dev` and of other sweeps.
  const pullHost =
    cloudModels.length > 0 ? await freeOllamaHost() : OLLAMA_HOST;
  cleanup.pull = await startPullServer({ bin, host: pullHost });
  if (cloudModels.length > 0) {
    cleanup.standIn = await startStandIn(cloudModels, pullHost, run);
    log(
      `Cloud stand-in for ${cloudModels.join(", ")} is up at ${cleanup.standIn.host}`
    );
  }
  const host = cleanup.standIn?.host ?? pullHost;
  const roles = modelRoles(setups, chat);
  const check = await checkModels(host, roles);
  statusLine("Not pulled yet", check.missing);
  statusLine("Cannot think (these run with Thinking off)", check.cannotThink);
  if (check.problems.length > 0) {
    const message = `Model problems:\n  ${check.problems.join("\n  ")}`;
    if (!dryRun) {
      throw new Stop(message);
    }
    console.error(message);
  }
  return {
    bin,
    check,
    digests: await snapshotDigests(modelsOf(setups, chat), host),
    host,
  };
}

async function dreamMissesFor(
  plan: RunPlan,
  people: ReadonlyMap<string, LoadedPerson>,
  digests: DigestLookup
): Promise<Set<string>> {
  const misses = new Set<string>();
  for (const group of plan.groups) {
    for (const planned of plan.people) {
      const person = people.get(planned.id);
      if (person === undefined || !needsDream(person)) {
        continue;
      }
      // biome-ignore lint/performance/noAwaitInLoops: each key is a few small file reads.
      const key = await dreamKeyFor(
        {
          dreamPrompt: group.dreamPrompt,
          embedModel: group.embedModel,
          memory: group.memory,
          person,
          summaryModel: group.summaryModel,
        },
        digests
      );
      const cached =
        evalCacheEnabled() &&
        cachedDreamEntry(key.key, evalCacheDir()) !== null;
      if (!cached) {
        misses.add(dreamMissKey(group.dreamKeyId, person.id));
      }
    }
  }
  return misses;
}

/** Prints the hours and dollars the sweep should take. */
async function printEstimate(
  planned: Planned,
  plan: RunPlan,
  digests: DigestLookup,
  runDir: string
): Promise<Estimate> {
  const { sweep } = planned.loaded;
  const ids = cloudPriceIds(sweep);
  const cloudModels = cloudModelsOf(plan.setups, true);
  const book = await loadPriceBook(
    [
      { fallback: DEFAULT_PRICE, id: ids.judge },
      {
        fallback:
          sweep.cloud === "claude"
            ? DEFAULT_PRICE
            : DEFAULT_SIMULATED_USER_PRICE,
        id: ids.simulatedUser,
      },
      ...cloudModels.map((model) => ({
        fallback: DEFAULT_PRICE,
        id: cloudGatewayId(model),
      })),
    ],
    priceCacheFile(runDir)
  );
  const estimate = estimateRun({
    dreamMisses: await dreamMissesFor(plan, planned.peopleById, digests),
    history: loadTimingHistory(join(agentDir, "evals", "reports")),
    judgeCheck: await judgeCheckSize(sweep.tests),
    plan,
    prices: {
      cloudModels: Object.fromEntries(
        cloudModels.map((model) => [
          model,
          book.prices[cloudGatewayId(model)] ?? DEFAULT_PRICE,
        ])
      ),
      judge: book.prices[ids.judge] ?? DEFAULT_PRICE,
      simulatedUser:
        book.prices[ids.simulatedUser] ?? DEFAULT_SIMULATED_USER_PRICE,
    },
    sweep,
  });
  for (const line of formatEstimate(estimate, {
    capUsd: sweep.spendingCapUsd,
    cloud: sweep.cloud,
    defaultedPrices: book.defaulted,
  })) {
    log(line);
  }
  return estimate;
}

/**
 * The gateway ids that price the judge and the simulated user. On the Claude
 * plan these are the Anthropic API prices, for an estimate of what the calls
 * would cost. Nothing is billed unless usage credits are on.
 */
function cloudPriceIds(sweep: SweepFile): {
  judge: string;
  simulatedUser: string;
} {
  const judge = activeJudge(sweep).model;
  const user = activeSimulatedUser(sweep).model;
  return sweep.cloud === "claude"
    ? { judge: apiPriceId(judge), simulatedUser: apiPriceId(user) }
    : { judge, simulatedUser: user };
}

/**
 * Why the judge, the simulated user, and any cloud model for Chat and Dream
 * cannot run. On AI Gateway they need a key. On the Claude plan the claude CLI
 * must be signed in with a plan.
 */
async function cloudProblems(
  sweep: SweepFile,
  cloudModels: readonly string[] = []
): Promise<string[]> {
  // A cloud model for Chat and Dream goes where the judge goes, so it needs
  // nothing more.
  if (sweep.cloud === "claude") {
    const problem = await claudeProblem();
    return problem === undefined ? [] : [problem];
  }
  if (Object.keys(gatewayCredentials()).length > 0) {
    return [];
  }
  const also = cloudModels.length === 0 ? "" : ` or ${cloudModels.join(", ")}`;
  return [
    `No AI_GATEWAY_API_KEY or VERCEL_OIDC_TOKEN is set, so the judge (${activeJudge(sweep).model})${also} cannot run on AI Gateway. Put one in agent/.env.local, or run on your Claude plan with CLOUD=claude.`,
  ];
}

/**
 * Stops the run when the simulated user cannot run on AI Gateway: no provider
 * within the price limit, or no price. A dry run says so and goes on. A plan
 * run has no providers or prices to read, and its sign-in is checked with the
 * judge's.
 */
async function checkSimulatedUser(
  sweep: SweepFile,
  runDir: string,
  dryRun: boolean
): Promise<void> {
  const simulatedUser = activeSimulatedUser(sweep);
  if (simulatedUser.cloud !== "gateway") {
    return;
  }
  const problem = await simulatedUserProblem(simulatedUser, runDir);
  if (problem === undefined) {
    return;
  }
  console.error(problem);
  if (!dryRun) {
    throw new Stop("", 2);
  }
  log("A real run would stop here.");
}

/** The keys the `eve eval` processes get. A plan run needs none. */
function cloudCredentials(sweep: SweepFile): Record<string, string> {
  return sweep.cloud === "claude" ? {} : credentialsFrom();
}

/**
 * What the run's cloud calls came to, for the last line of a run. `spent` is
 * the whole ledger, the cloud models' calls included, and their share gets a
 * figure of its own.
 */
function spendingLine(
  sweep: SweepFile,
  runDir: string,
  actual: { cloudModelUsd: number; spent: number },
  estimated: { cloudModelUsd: number; costUsd: number }
): string {
  const models =
    actual.cloudModelUsd > 0 || estimated.cloudModelUsd > 0
      ? ` The cloud models' share was $${actual.cloudModelUsd.toFixed(2)} (estimated $${estimated.cloudModelUsd.toFixed(2)}).`
      : "";
  if (sweep.cloud !== "claude") {
    return `Cloud spending $${actual.spent.toFixed(2)} (estimated $${estimated.costUsd.toFixed(2)}).${models}`;
  }
  const limit = planLimitReached(runDir);
  const at =
    limit === undefined || limit.at.length === 0
      ? ""
      : ` at ${new Date(limit.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
  return `Claude plan: about $${actual.spent.toFixed(2)} at API prices, not billed unless usage credits are on (estimated $${estimated.costUsd.toFixed(2)}).${models}${limit === undefined ? "" : ` The plan's usage limit was reached${at}, so later cloud calls were not graded.`}`;
}

async function confirmRun(options: CliOptions): Promise<void> {
  if (options.yes) {
    return;
  }
  if (!process.stdin.isTTY) {
    throw new Stop(
      "Not a terminal, so there is nobody to ask. Pass --yes to run.",
      2
    );
  }
  if (!(await ask("Continue? [y/N] "))) {
    throw new Stop("Stopped before anything ran.", 0);
  }
}

export interface PullDeps {
  host: string;
  pull: (bin: string, host: string, model: string) => Promise<void>;
}

export interface PulledModels {
  /** Chat models that cannot think, including the ones just pulled. */
  cannotThink: Set<string>;
  /** Digests read after the pulls, so a model pulled just now has one. */
  digests: DigestLookup;
}

/**
 * Pulls what is missing, then checks again and reads the digests. The digests
 * of the models that were already there were read earlier, but a model pulled
 * now has none yet, and the Dream cache key needs it. Ollama is still up here:
 * the pull server stops after this.
 */
export async function pullMissing(
  inspected: OllamaCheck,
  setups: readonly Setup[],
  deps: PullDeps = { host: inspected.host ?? OLLAMA_HOST, pull: pullModel },
  chat = true
): Promise<PulledModels> {
  for (const model of inspected.check.missing) {
    // biome-ignore lint/performance/noAwaitInLoops: pulls run one at a time so the progress is readable.
    await deps.pull(inspected.bin, deps.host, model);
  }
  const cannotThink = new Set(inspected.check.cannotThink);
  if (inspected.check.missing.length === 0) {
    return { cannotThink, digests: inspected.digests };
  }
  const again = await checkModels(deps.host, modelRoles(setups, chat));
  const problems = [
    ...again.problems,
    ...again.missing.map((model) => `${model} is still not in Ollama.`),
  ];
  if (problems.length > 0) {
    throw new Stop(`Model problems:\n  ${problems.join("\n  ")}`);
  }
  for (const model of again.cannotThink) {
    cannotThink.add(model);
  }
  return {
    cannotThink,
    digests: await snapshotDigests(modelsOf(setups, chat), deps.host),
  };
}

async function buildAll(
  plan: RunPlan,
  runDir: string
): Promise<Map<Memory, string>> {
  const builds = new Map<Memory, string>();
  for (const memory of plan.memoryValues) {
    // biome-ignore lint/performance/noAwaitInLoops: Zig builds are heavy; one at a time.
    const binary = await buildSage({
      logFile: join(runDir, "logs", `build-mem-${memory}.log`),
      memory,
      root,
    });
    builds.set(memory, binary);
  }
  return builds;
}

/** What the wait for the plan's usage limit reads from the run. */
type LimitContext = Pick<RunContext, "abort" | "runDir"> & {
  sweep: Pick<SweepFile, "cloud">;
};

/** The plan's usage limit, when this run is on the Claude plan and has reached it. */
function planLimitOf(ctx: LimitContext): PlanLimit | undefined {
  return ctx.sweep.cloud === "claude"
    ? planLimitReached(ctx.runDir)
    : undefined;
}

async function runLoop(ctx: RunContext, plan: RunPlan): Promise<void> {
  for (const memory of plan.memoryValues) {
    for (const group of plan.groups.filter((g) => g.memory === memory)) {
      for (const person of plan.people) {
        // Past the limit, a person's calls would all go ungraded.
        if (ctx.abort.aborted || planLimitOf(ctx) !== undefined) {
          return;
        }
        // biome-ignore lint/performance/noAwaitInLoops: one Sage at a time; local generation never overlaps.
        await runPersonUnit(ctx, group, person.id);
      }
    }
  }
}

export interface RoundDeps {
  /** Tests replace the clock and the wait. */
  now?: () => Date;
  wait?: typeof waitUntil;
}

/**
 * Runs rounds until one ends below the Claude plan's usage limit. In a round,
 * `runLoop` starts no new person once the limit is reached, and the grading
 * under way ends. Then the run waits for the limit to reset, resets each step
 * the limit cut short, and runs another round, which skips what finished.
 * Returns how long it waited.
 */
export async function runRounds(
  ctx: LimitContext,
  progress: Progress,
  round: () => Promise<void>,
  deps: RoundDeps = {}
): Promise<number> {
  const wait = deps.wait ?? waitUntil;
  let waitedMs = 0;
  for (;;) {
    // biome-ignore lint/performance/noAwaitInLoops: each round runs what the last one left.
    await round();
    const limit = planLimitOf(ctx);
    if (limit === undefined || ctx.abort.aborted) {
      return waitedMs;
    }
    const retryAt = planRetryAt(limit, deps.now?.() ?? new Date());
    log(
      `\nThe Claude plan's usage limit was reached${limit.message.length > 0 ? ` (${limit.message})` : ""}. Waiting until ${formatClock(retryAt)} to go on. Press Ctrl-C to stop, and --resume later.`
    );
    waitedMs += await wait(retryAt, { abort: ctx.abort });
    if (ctx.abort.aborted) {
      return waitedMs;
    }
    clearPlanLimit(ctx.runDir);
    const cutShort = stepsCutShortByPlanLimit(ctx.runDir);
    for (const step of cutShort) {
      progress.reset(step);
    }
    log(describeCutShort(cutShort) ?? "Going on with the run.");
  }
}

/** A time to wait for, as this Mac's clock shows it, with the day when it isn't today. */
function formatClock(time: Date): string {
  const clock = time.toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
  return time.toDateString() === new Date().toDateString()
    ? clock
    : `${time.toLocaleDateString([], { day: "numeric", month: "short", weekday: "short" })}, ${clock}`;
}

interface RunFacts {
  estimate: { cloudModelUsd: number; costUsd: number; hours: number };
  judgeCheck: SweepSummary["judgeCheck"];
  started: number;
  /** How long this session waited for the plan's usage limit to reset. */
  waitedMs: number;
}

/** Assembles and writes the setup reports and the sweep summary. Returns how many setups reported. */
async function writeAllReports(
  ctx: RunContext,
  plan: RunPlan,
  loaded: LoadedSweep,
  run: RunFacts
): Promise<number> {
  const commit = await gitCommit();
  const content = await contentCommit();
  const peopleIds = plan.people.map((person) => person.id);
  const reports: SetupReport[] = [];
  const details: ReportDetails[] = [];
  for (const setup of plan.setups) {
    const data = collectSetupData(
      ctx.runDir,
      { dreamKeyId: dreamKeyId(setup), setupId: setupIdOf(setup) },
      peopleIds
    );
    if (data.rows.length === 0 && data.transcripts.length === 0) {
      continue;
    }
    for (const person of data.details) {
      details.push(
        assembleDetails({
          ...person,
          setupId: setupIdOf(setup),
          sweepId: ctx.sweepId,
        })
      );
    }
    reports.push(
      assembleSetupReport({
        contentCommit: content,
        gitCommit: commit,
        people: peopleIds,
        personShare: personShareOf(plan, setup),
        promptShas: promptShasFor(setup, ctx.overlays),
        rows: data.rows,
        setup,
        swap: readSwapReading(ctx.runDir, setupIdOf(setup)),
        sweep: ctx.sweep,
        sweepId: ctx.sweepId,
        transcripts: data.transcripts,
      })
    );
  }
  const spent = spentUsd(ctx.runDir);
  const cloudModelUsd = standInSpend(
    join(ctx.runDir, STANDIN_LOG_NAME),
    cloudModelsOf(plan.setups, true)
  );
  const hours = (Date.now() - run.started) / 3_600_000;
  const summary = assembleSweepSummary({
    actual: { costUsd: spent, hours },
    cloudModelUsd,
    estimate: run.estimate,
    judgeCheck: run.judgeCheck,
    reports,
    sweep: ctx.sweep,
    sweepFile: `${loaded.name}.yaml`,
    sweepId: ctx.sweepId,
  });
  const written = writeReports(ctx.reportsDir, reports, summary, details);
  log(
    `Wrote ${written.length} file${written.length === 1 ? "" : "s"} to ${ctx.reportsDir}`
  );
  for (const line of describeRanking(summary, reports)) {
    log(line);
  }
  const waited =
    run.waitedMs > 0
      ? `, ${(run.waitedMs / 3_600_000).toFixed(1)} of them waiting for the Claude plan's usage limit to reset`
      : "";
  log(
    `Took ${hours.toFixed(1)} hours${waited} (estimated ${run.estimate.hours.toFixed(1)}). ${spendingLine(
      ctx.sweep,
      ctx.runDir,
      {
        cloudModelUsd: Object.values(cloudModelUsd).reduce(
          (sum, usd) => sum + usd,
          0
        ),
        spent,
      },
      run.estimate
    )}`
  );
  return reports.length;
}

/** The old runner ended by asking about an upload. The script still does the asking. */
function offerUpload(): void {
  spawnSync("sh", [join(root, "scripts", "eval-upload.sh")], {
    cwd: root,
    // The upload needs the Blob variables. It does not need a gateway key.
    env: uploadEnv(),
    stdio: "inherit",
  });
}

// ---------------------------------------------------------------------------
// Resuming
// ---------------------------------------------------------------------------

/** The run folders that have a plan file, newest last. For the message when `--resume` names none. */
function knownRuns(): string[] {
  try {
    return readdirSync(runsDir)
      .filter((name) => readPlanFile(join(runsDir, name)) !== null)
      .sort();
  } catch {
    return [];
  }
}

/**
 * The sweep file a run uses. A new run takes `--sweep`. A resumed run takes the
 * name its plan file recorded, because `make eval` always passes `--sweep`, and
 * its default is `default`. Naming another sweep for a resume is a mistake.
 */
export function sweepNameOf(
  options: CliOptions,
  recorded: PlanFile | null
): string {
  if (recorded === null) {
    return options.sweep;
  }
  if (options.sweep !== "default" && options.sweep !== recorded.sweepFile) {
    throw new Stop(
      `${recorded.sweepId} is a ${recorded.sweepFile} sweep, and --sweep says ${options.sweep}. Leave --sweep out to resume it.`,
      2
    );
  }
  return recorded.sweepFile;
}

/**
 * The judge check, unless an earlier run of this sweep passed it. It writes
 * its rows into the run folder and appends to them, so a check that was
 * stopped halfway starts from scratch.
 */
export async function judgeCheckOnce(
  progress: Progress,
  run: JudgeCheckRun,
  deps?: JudgeCheckDeps
): Promise<JudgeCheckResult> {
  const step: Step = { kind: "judge-check" };
  const earlier = sweepSummarySchema.shape.judgeCheck.safeParse(
    progress.readMarker(step)?.data
  );
  if (progress.isDone(step) && earlier.success && earlier.data.passed) {
    return {
      checked: 0,
      lines: ["Judge check: passed in an earlier run, so it is not run again."],
      ok: true,
      summary: earlier.data,
    };
  }
  progress.reset(step);
  const result = await runJudgeCheck(run, deps);
  if (!result.ok) {
    throw new Stop(result.lines.join("\n"));
  }
  progress.markDone(step, result.summary);
  return result;
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

/**
 * Reads the plan file of the run to resume, if there is one, and loads the
 * sweep the run uses. `--compare` is applied to the sweep file.
 */
async function loadRun(
  options: CliOptions
): Promise<{ loaded: LoadedSweep; recorded: PlanFile | null }> {
  const recorded =
    options.resume === undefined
      ? null
      : readPlanFile(join(runsDir, options.resume));
  if (options.resume !== undefined && recorded === null) {
    throw new Stop(
      `Nothing to resume: ${join(runsDir, options.resume, PLAN_FILE)} does not exist. A run writes it when it starts, so the id is wrong or the run never began. The runs here: ${knownRuns().join(", ") || "none"}.`,
      2
    );
  }
  const sweepName = sweepNameOf(options, recorded);
  heading(
    `${options.resume === undefined ? "Sweep" : "Resuming"} ${sweepName}${options.dryRun ? " (dry run)" : ""}`
  );
  const loaded = await loadSweep(sweepName, process.env, undefined, {
    cloud: options.cloud,
    compare: options.compare,
  });
  for (const note of loaded.notes) {
    log(note);
  }
  return { loaded, recorded };
}

interface OpenedRun {
  /** Finished steps that the Claude plan's usage limit cut short. A resume runs them again. */
  cutShort: Step[];
  planFile: PlanFile;
  progress: Progress;
  runDir: string;
  sweepFile: string;
  sweepId: string;
}

/**
 * The run folder, the plan file, and the done markers. A new run gets an id
 * and a plan. A resumed run keeps its id, and the plan it recorded must match
 * what is about to run: the hash of the resolved sweep, the setups, and the
 * people. The resolved sweep is written again, as it was the first time.
 */
function openRun(
  options: CliOptions,
  planned: Planned,
  recorded: PlanFile | null
): OpenedRun {
  const { loaded } = planned;
  const sweepId = options.resume ?? claimRunDir(runsDir, loaded.name);
  const runDir = join(runsDir, sweepId);
  let planFile: PlanFile;
  try {
    planFile = planFileFor(
      sweepId,
      recorded,
      {
        people: planned.selected.map((person) => person.id),
        setupIds: planned.setups.map(setupIdOf),
        sweepFile: loaded.name,
        sweepHash: sweepHash(loaded.sweep),
      },
      options.resume !== undefined
    );
  } catch (error) {
    throw stopFrom(error, false);
  }
  const cutShort =
    options.resume === undefined ? [] : stepsCutShortByPlanLimit(runDir);
  if (options.resume !== undefined) {
    for (const line of describeResume(
      planFile,
      doneCounts(runDir, cutShort),
      cutShort
    )) {
      log(line);
    }
  }
  mkdirSync(join(runDir, "logs"), { recursive: true });
  const sweepFile = join(runDir, "sweep.json");
  writeFileSync(sweepFile, resolvedSweepJson(loaded.sweep));
  return {
    cutShort,
    planFile,
    progress: createProgress(runDir),
    runDir,
    sweepFile,
    sweepId,
  };
}

/**
 * Writes the plan file for this session, and arranges for the time taken to be
 * saved when the run ends, however it ends. Time counts across sessions, so the
 * report says how long the whole sweep took. Returns the moment the sweep
 * started, as if it had never stopped. A dry run writes no plan file, so there
 * is nothing to resume.
 */
function trackElapsed(
  options: CliOptions,
  cleanup: Cleanup,
  runDir: string,
  planFile: PlanFile
): number {
  const sweepStarted = Date.now() - planFile.priorMs;
  if (!options.dryRun) {
    const sessions = planFile.sessions + 1;
    writePlanFile(runDir, { ...planFile, sessions });
    cleanup.elapsed = () =>
      writePlanFile(runDir, {
        ...planFile,
        priorMs: Date.now() - sweepStarted,
        sessions,
      });
  }
  return sweepStarted;
}

async function sweepBody(
  options: CliOptions,
  cleanup: Cleanup,
  abort: { aborted: boolean }
): Promise<number> {
  const { loaded, recorded } = await loadRun(options);
  const standalone = standaloneTest(loaded.sweep.tests);
  if (standalone !== null) {
    if (options.resume !== undefined) {
      throw new Stop(
        `${options.resume} is a ${standalone} sweep, which has no steps to skip. It runs in minutes, so run it again instead of resuming it.`,
        2
      );
    }
    return await runStandaloneSweep(
      standalone,
      options,
      loaded,
      cleanup,
      abort
    );
  }
  const planned = await planSweep(options, loaded);
  const { peopleById, resolved } = planned;
  const { sweep } = loaded;
  const { cutShort, planFile, progress, runDir, sweepFile, sweepId } = openRun(
    options,
    planned,
    recorded
  );
  const sweepStarted = trackElapsed(options, cleanup, runDir, planFile);
  // A new session tries the plan again, in case its usage limit has reset.
  clearPlanLimit(runDir);

  // The simulated user goes first, before any local work. A sweep with
  // conversations cannot hold one without it, and a night of generation should
  // not be spent finding that out at the first conversation.
  if (runsConversations(planned.resolved.prefixes)) {
    await checkSimulatedUser(sweep, runDir, options.dryRun);
  }

  const { chat } = planned.plan;
  heading(chat ? "Chat prompts and grade target" : "Grade target");
  const { overlays, targetRoot } = await prepareRoots(planned.setups, chat);
  const eveStub = await startEveServer({
    agentDir,
    logFile: join(runDir, "logs", "grade-target.log"),
    ollamaBaseUrl: ollamaApiBase(OLLAMA_HOST),
    root: targetRoot,
    today: EVAL_TODAY,
    withWorkflowGuard: false,
  });
  cleanup.eveStub = eveStub;
  log(`Grade target is up at ${eveStub.url}`);

  heading("Models and estimate");
  const inspected = await inspectModels(
    cleanup,
    planned.setups,
    options.dryRun,
    chat,
    { runDir, sweep, sweepId }
  );
  const cannotThink = new Set(inspected.check.cannotThink);
  let setups = thinkingOffWhereImpossible(planned.setups, cannotThink);
  let plan = buildPlan(setups, planned.selected, sweep, { chat });
  const estimate = await printEstimate(
    planned,
    plan,
    inspected.digests,
    runDir
  );
  const missingKeys = await cloudProblems(
    sweep,
    cloudModelsOf(planned.setups, chat)
  );
  for (const note of missingKeys) {
    console.error(note);
  }
  if (options.dryRun) {
    log(
      "\nDry run: no models ran, and nothing was built or pulled. A real run starts with the judge check."
    );
    return 0;
  }
  if (missingKeys.length > 0) {
    throw new Stop("", 2);
  }
  await confirmRun(options);
  // Only now, so a resume you turn down deletes nothing.
  for (const step of cutShort) {
    progress.reset(step);
  }

  // The check goes before any local work, so a judge that misses a planted
  // failure costs a few cents and not a night.
  heading("Judge check");
  const judgeCheck = await judgeCheckOnce(progress, {
    agentDir,
    credentials: cloudCredentials(sweep),
    runDir,
    stubUrl: eveStub.url,
    sweepFile,
    sweepId,
  });
  for (const line of judgeCheck.lines) {
    log(line);
  }

  heading("Pulling models");
  const pulled = await pullMissing(inspected, planned.setups, undefined, chat);
  const thinkers = pulled.cannotThink;
  setups = thinkingOffWhereImpossible(planned.setups, thinkers);
  plan = buildPlan(setups, planned.selected, sweep, { chat });
  // Sage binds the port itself, so the pull server goes first. With the cloud
  // stand-in, the pull server stays up: the stand-in passes every local model
  // to it, and Sage uses the stand-in and starts no Ollama of its own.
  if (cleanup.standIn === null) {
    await cleanup.pull?.stop();
    cleanup.pull = null;
  }

  heading("Building Sage");
  const builds = await buildAll(plan, runDir);

  const ctx: RunContext = {
    abort,
    agentDir,
    builds,
    cannotThink: thinkers,
    credentials: cloudCredentials(sweep),
    digests: pulled.digests,
    failures: [],
    filters: options.eveFilters,
    listCache: new Map(),
    ollama:
      cleanup.standIn === null
        ? { bin: inspected.bin, host: OLLAMA_HOST }
        : {
            bin: inspected.bin,
            host: cleanup.standIn.host,
            limitedCalls: cleanup.standIn.limitedCalls,
            standInPort: cleanup.standIn.port,
          },
    overlays,
    passesWithFailures: 0,
    people: peopleById,
    pool: new JobPool(MAX_GRADE_PROCESSES),
    prefixes: resolved.prefixes,
    progress,
    reportsDir: join(agentDir, "evals", "reports"),
    root,
    runDir,
    stubUrl: eveStub.url,
    sweep,
    sweepFile,
    sweepId,
  };
  mkdirSync(ctx.reportsDir, { recursive: true });

  heading("Running");
  const waitedMs = await runRounds(ctx, progress, async () => {
    await runLoop(ctx, plan);
    await ctx.pool.drain();
  });

  heading("Reports");
  const reported = await writeAllReports(ctx, plan, loaded, {
    estimate,
    judgeCheck: judgeCheck.summary,
    started: sweepStarted,
    waitedMs,
  });
  if (ctx.failures.length > 0) {
    console.error(`\n${ctx.failures.length} problem(s):`);
    for (const failure of ctx.failures) {
      console.error(`  ${failure}`);
    }
  }
  if (reported > 0) {
    offerUpload();
  }
  return ctx.failures.length > 0 || ctx.passesWithFailures > 0 ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Sweeps with no Sage: calibration and head-to-head
// ---------------------------------------------------------------------------

interface StandaloneRoots {
  runDir: string;
  stubUrl: string;
  sweepFile: string;
  sweepId: string;
}

/** Makes the run folder, writes the resolved sweep, and starts the stub grade target. */
async function startStandalone(
  loaded: LoadedSweep,
  cleanup: Cleanup
): Promise<StandaloneRoots> {
  const sweepId = claimRunDir(runsDir, loaded.name);
  const runDir = join(runsDir, sweepId);
  mkdirSync(join(runDir, "logs"), { recursive: true });
  const sweepFile = join(runDir, "sweep.json");
  writeFileSync(sweepFile, resolvedSweepJson(loaded.sweep));
  heading("Grade target");
  const { targetRoot } = await prepareRoots([], false);
  const eveStub = await startEveServer({
    agentDir,
    logFile: join(runDir, "logs", "grade-target.log"),
    ollamaBaseUrl: ollamaApiBase(OLLAMA_HOST),
    root: targetRoot,
    today: EVAL_TODAY,
    withWorkflowGuard: false,
  });
  cleanup.eveStub = eveStub;
  log(`Grade target is up at ${eveStub.url}`);
  return { runDir, stubUrl: eveStub.url, sweepFile, sweepId };
}

/** Prints an estimate, and the cap warning when it passes the sweep's cap. */
function printStandaloneEstimate(
  estimate: StandaloneEstimate,
  extras: {
    capUsd: number;
    cloud: SweepFile["cloud"];
    defaulted: readonly string[];
    lines?: string[];
  }
): void {
  for (const line of estimate.lines) {
    log(line);
  }
  for (const line of extras.lines ?? []) {
    log(`  ${line}`);
  }
  if (extras.defaulted.length > 0) {
    log(
      `  No gateway price for ${extras.defaulted.join(", ")}; the estimate uses default prices.`
    );
  }
  if (extras.cloud === "claude") {
    log(
      "  On your Claude plan these dollars are API prices, not billed unless usage credits are on."
    );
    log(`  ${PLAN_LIMIT_NOTE}`);
    log(`  ${USAGE_CREDITS_NOTE}`);
  } else if (estimate.costUsd > extras.capUsd) {
    log(
      `  The estimate is over the $${extras.capUsd} spending cap. Past the cap, the rest is marked "not graded".`
    );
  }
}

interface StandaloneInputs {
  /** Judge calls the pass will make. */
  calls: number;
  /** The sweep a head-to-head compares. */
  compare?: string;
  /** What a head-to-head will compare. An item the pass records no row for counts as not graded. */
  plan?: HeadToHeadPlan;
  /** The calibration samples in use. */
  samples: string[];
  /** The setups a head-to-head compares, best first. */
  setups: string[];
}

/**
 * What the pass will work on, read before anything is built or started, so a
 * missing sample, an ungraded sample, or a sweep that is not finished stops
 * the run here.
 */
function standaloneInputs(
  kind: "calibration" | "head-to-head",
  sweep: LoadedSweep["sweep"]
): StandaloneInputs {
  try {
    if (kind === "calibration") {
      const inputs = calibrationInputs(sweep.compare);
      log(
        `${inputs.graded} of ${inputs.sampled} sampled replies are graded (${inputs.samples.join(", ")}).`
      );
      return { calls: inputs.graded, samples: inputs.samples, setups: [] };
    }
    const { compare } = sweep;
    if (compare === undefined) {
      throw new Stop(
        "head-to-head needs a finished sweep to compare. Pass --compare <sweep id> (the id is a file name in agent/evals/reports/, before .sweep.json), or set compare in the sweep file.",
        2
      );
    }
    const preflight = headToHeadPreflight(compare, sweep.compareTop, {
      reportsDir: reportsRoot,
      runsDir,
    });
    for (const line of describeHeadToHeadPlan(preflight.plan)) {
      log(line);
    }
    return {
      calls: preflight.calls,
      compare,
      plan: preflight.plan,
      samples: [],
      setups: preflight.plan.setups,
    };
  } catch (error) {
    throw stopFrom(error, true);
  }
}

/** Prints the estimate for a standalone sweep, and returns its dollars. */
async function standaloneEstimate(
  kind: "calibration" | "head-to-head",
  loaded: LoadedSweep,
  roots: StandaloneRoots,
  calls: number
): Promise<number> {
  const { sweep } = loaded;
  const judgeId = cloudPriceIds(sweep).judge;
  const book = await loadPriceBook(
    [{ fallback: DEFAULT_PRICE, id: judgeId }],
    priceCacheFile(roots.runDir)
  );
  const price = book.prices[judgeId] ?? DEFAULT_PRICE;
  const estimate =
    kind === "calibration"
      ? estimateCalibration(calls, price)
      : estimateHeadToHead(calls, price);
  // Head-to-head runs the judge check first, as every sweep that uses the judge does.
  const checkUsd =
    kind === "head-to-head"
      ? estimateJudgeCheck(await judgeCheckSize(), price)
      : 0;
  const note =
    kind === "calibration"
      ? "There is no judge check, because this sweep measures the judge."
      : `The judge check that starts the sweep adds about $${checkUsd.toFixed(2)}.`;
  const total = estimate.costUsd + checkUsd;
  printStandaloneEstimate(
    { ...estimate, costUsd: total },
    {
      capUsd: sweep.spendingCapUsd,
      cloud: sweep.cloud,
      defaulted: book.defaulted,
      lines: [note],
    }
  );
  return total;
}

/**
 * `tests: [calibration]` and `tests: [head-to-head]`. Each is one grade pass
 * against the stub target. They start no Sage and no Ollama, build nothing,
 * and pull nothing. Head-to-head runs the judge check first, like any sweep
 * that uses the judge. Calibration does not: it measures the judge against
 * your grades, and a judge that fails the check should still show its numbers.
 */
async function runStandaloneSweep(
  kind: "calibration" | "head-to-head",
  options: CliOptions,
  loaded: LoadedSweep,
  cleanup: Cleanup,
  abort: { aborted: boolean }
): Promise<number> {
  const { sweep } = loaded;
  heading(kind === "calibration" ? "Calibration" : "Head to head");
  const resolved = resolveTests(sweep.tests, join(agentDir, "evals"));
  if (resolved.missing.length > 0) {
    throw new Stop(
      `Eval files that do not exist: ${resolved.missing.join(", ")}.`,
      2
    );
  }
  const inputs = standaloneInputs(kind, sweep);
  const roots = await startStandalone(loaded, cleanup);
  heading("Estimate");
  const estimatedUsd = await standaloneEstimate(
    kind,
    loaded,
    roots,
    inputs.calls
  );
  const missingKeys = await cloudProblems(sweep);
  for (const note of missingKeys) {
    console.error(note);
  }
  if (options.dryRun) {
    log("\nDry run: no judge call was made.");
    return 0;
  }
  if (missingKeys.length > 0) {
    throw new Stop("", 2);
  }
  await confirmRun(options);

  const credentials = cloudCredentials(sweep);
  if (kind === "head-to-head") {
    heading("Judge check");
    const check = await runJudgeCheck({
      agentDir,
      credentials,
      runDir: roots.runDir,
      stubUrl: roots.stubUrl,
      sweepFile: roots.sweepFile,
      sweepId: roots.sweepId,
    });
    if (!check.ok) {
      throw new Stop(check.lines.join("\n"));
    }
    for (const line of check.lines) {
      log(line);
    }
  }

  heading(kind === "calibration" ? "Comparing with your grades" : "Comparing");
  const result = await runStandalone({
    agentDir,
    credentials,
    filters: options.eveFilters,
    name: kind,
    prefixes: resolved.prefixes.grade,
    runDir: roots.runDir,
    stubUrl: roots.stubUrl,
    sweepFile: roots.sweepFile,
    sweepId: roots.sweepId,
  });
  heading("Result");
  const spent = spentUsd(roots.runDir);
  const unwritten = unwrittenReason(kind, result, abort.aborted);
  if (unwritten !== null) {
    log(unwritten);
  } else if (kind === "calibration") {
    reportCalibration(activeJudge(sweep), inputs, result.rows, roots, spent);
  } else {
    reportHeadToHead(activeJudge(sweep), inputs, result.rows, roots, spent);
  }
  log(
    spendingLine(
      sweep,
      roots.runDir,
      { cloudModelUsd: 0, spent },
      { cloudModelUsd: 0, costUsd: estimatedUsd }
    )
  );
  for (const problem of result.problems) {
    console.error(problem);
  }
  return unwritten === null ? 0 : 1;
}

function reportCalibration(
  judge: JudgeSettings,
  inputs: StandaloneInputs,
  rows: Parameters<typeof readCalibration>[0],
  roots: StandaloneRoots,
  costUsd: number
): void {
  const report = calibrationReportOf({
    costUsd,
    humanGraded: inputs.calls,
    judge,
    reading: readCalibration(rows),
    samples: inputs.samples,
    sweepId: roots.sweepId,
  });
  for (const line of describeCalibration(report)) {
    log(line);
  }
  log(`Wrote ${writeCalibrationReport(reportsRoot, report)}`);
}

function reportHeadToHead(
  judge: JudgeSettings,
  inputs: StandaloneInputs,
  rows: Parameters<typeof readHeadToHead>[0],
  roots: StandaloneRoots,
  costUsd: number
): void {
  if (inputs.compare === undefined) {
    return;
  }
  const summary = headToHeadSummaryOf({
    costUsd,
    judge,
    reading: readHeadToHead(rows, inputs.plan),
    setups: inputs.setups,
    sweepId: roots.sweepId,
  });
  for (const line of describeHeadToHead(summary)) {
    log(line);
  }
  log(`Added to ${mergeHeadToHead(reportsRoot, inputs.compare, summary).path}`);
}

async function runSweep(options: CliOptions): Promise<number> {
  const cleanup: Cleanup = {
    elapsed: null,
    eveStub: null,
    pull: null,
    standIn: null,
  };
  const abort: { aborted: boolean } = { aborted: false };
  const onSignal = (signal: string): void => {
    if (abort.aborted) {
      killAllTracked();
      removeBuilds(root);
      removeOverlayRoots(agentDir);
      process.exit(130);
    }
    abort.aborted = true;
    console.error(`\n${signal}: stopping. Press Ctrl-C again to quit at once.`);
    // Sage gets SIGTERM first, so it can stop its own Ollama. Anything still
    // running after the grace period is ended, and so is a leftover Ollama.
    terminateAllTracked(SIGNAL_GRACE_MS).catch(() => {
      killAllTracked();
    });
  };
  process.on("SIGINT", () => onSignal("SIGINT"));
  process.on("SIGTERM", () => onSignal("SIGTERM"));
  process.on("exit", () => {
    killAllTracked();
    removeBuilds(root);
    removeOverlayRoots(agentDir);
  });

  try {
    removeLeftoverBuilds(root);
    removeLeftoverOverlayRoots(agentDir);
    return await sweepBody(options, cleanup, abort);
  } catch (error) {
    if (error instanceof Stop) {
      if (error.message.length > 0) {
        console.error(error.message);
      }
      return error.exitCode;
    }
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  } finally {
    cleanup.elapsed?.();
    await cleanup.eveStub?.stop();
    await cleanup.standIn?.stop();
    await cleanup.pull?.stop();
    killAllTracked();
    removeBuilds(root);
    removeOverlayRoots(agentDir);
  }
}

export async function main(): Promise<number> {
  let options: CliOptions;
  try {
    options = parseCli(process.argv.slice(2));
  } catch (error) {
    if (error instanceof CliError) {
      console.error(error.message);
      return error.exitCode;
    }
    throw error;
  }
  if (options.help) {
    log(USAGE);
    return 0;
  }
  loadEvalEnv(agentDir);
  if (!hasEvalContent()) {
    console.error(missingContentMessage());
    return 2;
  }
  return await runSweep(options);
}
