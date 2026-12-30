// The checks `make smoke-local` makes from inside Sage Local. It drives the
// copy that scripts/smoke-local.sh starts, through the automation server, and
// runs once for each launch: `first`, `relaunch`, `recovered`, and `content`.
//
// The journal is a scratch one with one made-up entry, or, for `content`, a
// copy of the dev journal. It never prints the password or a bridge answer.

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  dreamPollState,
  errorMessage,
  isDreamStartReady,
  isMatchingId,
  requireOk,
  resultBoolean,
  resultNumber,
  resultRecord,
} from "../evals/lib/bridge.ts";
import type { LoadedEntry } from "../evals/lib/dataset.ts";
import {
  type Automation,
  automationAt,
  BridgeTimeoutError,
  callBridge,
  saveJournalEntry,
  waitForAutomation,
} from "./automation.ts";
import { hasModel } from "./screenshots.ts";

/** One stage for each launch scripts/smoke-local.sh drives. */
export const stages = ["first", "relaunch", "recovered", "content"] as const;
export type Stage = (typeof stages)[number];

export function isStage(value: string | undefined): value is Stage {
  return (stages as readonly (string | undefined)[]).includes(value);
}

/**
 * Every command this script sends, besides `journal.save`, which automation.ts
 * sends for it. None of them can show a Touch ID sheet or a file dialog, write
 * a Keychain item, start the microphone, download or delete a model, or delete
 * an entry or a chat.
 */
export const allowedBridgeCommands = [
  "chat.agent",
  "chat.list",
  "chat.request",
  "dictation.status",
  "dream.start",
  "dream.status",
  "embeddings.generate",
  "embeddings.status",
  "encryption.enable",
  "journal.get",
  "journal.list",
  "journal.search",
  "lock.setIdleTimeout",
  "lock.setPassword",
  "lock.status",
  "lock.unlock",
  "ollama.models",
  "ollama.setupStatus",
  "onboarding.save",
  "onboarding.status",
] as const;
export type AllowedCommand = (typeof allowedBridgeCommands)[number];

/**
 * Commands that change nothing when sent twice. The automation server keeps
 * only the last answer, and the page makes bridge calls of its own, so an
 * answer can be lost. These are sent again when that happens. For the others,
 * the script reads Sage's state to learn whether the command ran.
 */
export const repeatSafeCommands: ReadonlySet<AllowedCommand> = new Set([
  "chat.agent",
  "chat.list",
  "dictation.status",
  "dream.status",
  "embeddings.generate",
  "embeddings.status",
  "journal.get",
  "journal.list",
  "journal.search",
  "lock.setIdleTimeout",
  "lock.status",
  "ollama.models",
  "ollama.setupStatus",
  "onboarding.save",
  "onboarding.status",
] as const);

/** The model a new chat uses on a fresh journal: `agent/agent/agent.ts`. */
export const chatModel = "qwen3.5:9b";

const entryTitle = "A late ferry";
const entryBody =
  "The ferry was late, so I read on the pier until the lights came on.";
const searchWord = "pier";
const chatText = "Say hello in one short sentence.";

const attemptTimeoutMs = 5000;
const attempts = 6;
// The first embedding also loads the model.
const embedTimeoutMs = 60_000;
// Argon2id, and with encryption on a rebuild of the file.
const lockTimeoutMs = 20_000;
const pageWaitMs = 60_000;
const localAiWaitMs = 60_000;
const chatWaitMs = 60_000;
// The first message loads the model, which can take a while on a small Mac.
const replyWaitMs = 10 * 60_000;
// Sage locks after 5 idle minutes, which stops Chat, so a slow reply would
// never arrive. Settings offers 30 minutes too, which outlasts the wait.
const idleTimeoutMs = 30 * 60_000;
// Dream has no time limit, only a cap on each reply, so a slow Mac can take a while.
const dreamWaitMs = 30 * 60_000;
const dreamPollMs = 2000;
const pollMs = 250;

interface SmokeState {
  entryId: number;
  password: string;
}

interface Context {
  automation: Automation;
  journal: string;
  requests: number;
  results: string;
}

function main(stage: Stage): void {
  const ctx: Context = {
    automation: automationAt(requiredEnv("SAGE_AUTOMATION_CWD")),
    journal: requiredEnv("SAGE_SMOKE_JOURNAL"),
    requests: 0,
    results: requiredEnv("SAGE_SMOKE_RESULTS"),
  };
  const stateFile = requiredEnv("SAGE_SMOKE_STATE");
  waitForAutomation(ctx.automation);

  if (stage === "first") {
    const state = runFirst(ctx);
    writeFileSync(stateFile, JSON.stringify(state), { mode: 0o600 });
    return;
  }
  if (stage === "content") {
    runContent(ctx);
    return;
  }
  const state = JSON.parse(readFileSync(stateFile, "utf8")) as SmokeState;
  runLocked(ctx, state);
  if (stage === "relaunch") {
    checkChatMessage(ctx);
  }
}

/** A fresh journal: setup, the journal, local AI, Chat, and the lock. */
function runFirst(ctx: Context): SmokeState {
  until("The page did not start setup.", pageWaitMs, () =>
    resultField(bridge(ctx, "onboarding.status"), "state") === "active"
      ? true
      : null
  );
  pass(ctx, "the page loaded and started setup");
  const entryId = saveEntry(ctx);
  checkEntry(ctx, entryId);
  const found = resultField(
    bridge(ctx, "journal.search", { query: searchWord }),
    "entries"
  );
  if (!rowIds(found).includes(entryId)) {
    throw new Error("Search did not find the entry that was just saved.");
  }
  pass(ctx, "an entry saves, reads back, and turns up in search");

  // Leave setup, so the page opens the app the way it does after setup. This
  // comes after the save, because the page sends a burst of calls when it
  // loads, and one of them could write over the answer to it.
  bridge(ctx, "onboarding.save", { state: "done" });
  automate(ctx, ["reload"]);

  checkLocalAi(ctx);
  waitForChat(ctx);
  pass(ctx, "Sage says Chat is ready");
  checkSpeechLibrary(ctx);
  checkEmbeddings(ctx, entryId);
  checkDream(ctx);

  const password = randomBytes(18).toString("base64url");
  settle(
    ctx,
    "lock.setPassword",
    { current: null, next: password },
    "passwordSet"
  );
  automate(ctx, ["native-command", "app.lock"]);
  until("Sage did not lock.", lockTimeoutMs, () =>
    resultBoolean(bridge(ctx, "lock.status"), "unlocked") ? null : true
  );
  checkRefusesWhileLocked(ctx);
  settle(ctx, "lock.unlock", { password }, "unlocked");
  checkEntry(ctx, entryId);
  pass(ctx, "Sage locks, refuses the journal, and the password unlocks it");

  // Without this, the check that the text is gone from the file later would
  // pass on a journal that never held it.
  if (!journalFileHolds(ctx.journal, entryBody)) {
    throw new Error(
      "The entry's text is not in app.db before encryption, so the check after it would mean nothing."
    );
  }
  settle(ctx, "encryption.enable", { password }, "encrypted");
  until("Sage did not finish encrypting the journal.", lockTimeoutMs, () => {
    const status = bridge(ctx, "lock.status");
    return resultBoolean(status, "securing") ||
      resultBoolean(status, "scrubbing")
      ? null
      : true;
  });
  checkEntry(ctx, entryId);
  waitForChat(ctx);
  pass(ctx, "encryption turns on, and Chat comes back");
  return { entryId, password };
}

/** The same journal again. It starts locked, and the password opens it. */
function runLocked(ctx: Context, state: SmokeState): void {
  const status = bridge(ctx, "lock.status");
  if (resultBoolean(status, "unlocked")) {
    throw new Error("Sage started unlocked, with a password set.");
  }
  if (!resultBoolean(status, "encrypted")) {
    throw new Error("Encryption is off after a relaunch.");
  }
  checkRefusesWhileLocked(ctx);
  if (journalFileHolds(ctx.journal, entryBody)) {
    throw new Error("The entry's text is still readable in app.db.");
  }
  pass(ctx, "Sage starts locked, and the entry is not readable in app.db");
  settle(ctx, "lock.unlock", { password: state.password }, "unlocked");
  checkEntry(ctx, state.entryId);
  pass(ctx, "the password opens the journal, and the entry is all there");
  // Asking also makes Sage try again when the Ollama that a force quit left
  // behind was slow to give up the port.
  checkLocalAi(ctx);
  waitForChat(ctx);
  pass(ctx, "Chat starts after the unlock");
}

/** A copy of the dev journal, with its setup rows taken out. */
function runContent(ctx: Context): void {
  const entries = Number(requiredEnv("SAGE_SMOKE_ENTRIES"));
  const chats = Number(requiredEnv("SAGE_SMOKE_CHATS"));
  const state = resultField(bridge(ctx, "onboarding.status"), "state");
  if (state !== "done") {
    throw new Error("Sage opens setup for a journal that has entries.");
  }
  const listedEntries = rowIds(
    resultField(bridge(ctx, "journal.list"), "entries")
  ).length;
  const listedChats = rowIds(
    resultField(bridge(ctx, "chat.list"), "conversations")
  ).length;
  if (listedEntries !== entries || listedChats !== chats) {
    throw new Error(
      `The dev journal has ${entries} entries and ${chats} chats, and Sage lists ${listedEntries} and ${listedChats}.`
    );
  }
  pass(
    ctx,
    `the dev journal's copy opens past setup with its ${entries} entries and ${chats} chats`
  );
  waitForChat(ctx);
  pass(ctx, "Sage says Chat is ready");
}

function saveEntry(ctx: Context): number {
  const entry: LoadedEntry = {
    body: entryBody,
    date: localDay(new Date()),
    fileName: "smoke.md",
    index: 1,
    stem: "smoke",
    title: entryTitle,
    wordCount: entryBody.split(" ").length,
  };
  try {
    return saveJournalEntry(ctx.automation, "smoke", entry);
  } catch (error) {
    if (!(error instanceof BridgeTimeoutError)) {
      throw error;
    }
    // The save may have run and only its answer been lost.
    const [id, ...more] = rowIds(
      resultField(bridge(ctx, "journal.list"), "entries")
    );
    if (id === undefined || more.length > 0) {
      throw new Error("Sage did not save the entry.", { cause: error });
    }
    return id;
  }
}

function checkEntry(ctx: Context, id: number): void {
  const entry = bridge(ctx, "journal.get", { id, offset: 0 });
  if (
    resultField(entry, "title") !== entryTitle ||
    resultField(entry, "chunk") !== entryBody
  ) {
    throw new Error("The entry did not read back the way it was saved.");
  }
}

function checkRefusesWhileLocked(ctx: Context): void {
  if (send(ctx, "journal.list").ok !== false) {
    throw new Error("Sage listed the journal while it was locked.");
  }
}

function checkLocalAi(ctx: Context): void {
  until("Local AI did not start.", localAiWaitMs, () => {
    const setup = bridge(ctx, "ollama.setupStatus");
    if (resultField(setup, "installed") === false) {
      throw new Error("Sage says this copy has no local AI.");
    }
    return resultBoolean(setup, "running") ? true : null;
  });
  pass(ctx, "Sage says local AI is running");
}

function waitForChat(ctx: Context): void {
  until("Chat did not become ready.", chatWaitMs, () => {
    const status = resultField(bridge(ctx, "chat.agent"), "status");
    if (status === "ready") {
      return true;
    }
    // Sage tries again after each of these. The port is busy for a moment
    // after a force quit, until the old Chat server ends.
    if (status === "starting" || status === "down" || status === "port_busy") {
      return null;
    }
    throw new Error(`Chat could not start: ${String(status)}.`);
  });
}

/**
 * What `dictation.status` says about the speech library. Sage loads it from
 * the app the first time it is asked, and answers `engine_missing` when that
 * fails. Dictation needs macOS 26, so an older Mac has nothing to load.
 */
export function speechLibraryResult(
  available: boolean,
  reason: unknown
): "loaded" | "missing" | "unsupported" {
  if (!available && reason === "unsupported_os") {
    return "unsupported";
  }
  return !available && reason === "engine_missing" ? "missing" : "loaded";
}

function checkSpeechLibrary(ctx: Context): void {
  const status = bridge(ctx, "dictation.status");
  const result = speechLibraryResult(
    resultBoolean(status, "available"),
    resultField(status, "reason")
  );
  if (result === "missing") {
    throw new Error("The speech library did not load from the app.");
  }
  if (result === "unsupported") {
    skip(ctx, "the speech library: dictation needs macOS 26");
    return;
  }
  pass(ctx, "the speech library loads from the app");
}

function checkEmbeddings(ctx: Context, entryId: number): void {
  if (!resultBoolean(bridge(ctx, "embeddings.status"), "modelPulled")) {
    skip(ctx, "embeddings: the embedding model is not on this Mac");
    return;
  }
  const made = bridge(ctx, "embeddings.generate", { id: entryId });
  if (
    resultNumber(made, "chunks") < 1 ||
    resultNumber(made, "dimensions") < 1
  ) {
    throw new Error("Local AI made no embedding for the entry.");
  }
  pass(ctx, "local AI embeds the entry");
}

function checkDream(ctx: Context): void {
  if (process.env.DREAM !== "1") {
    skip(ctx, "Dream: add DREAM=1 to run it");
    return;
  }
  const summaryModel = resultField(
    bridge(ctx, "ollama.setupStatus"),
    "summaryModel"
  );
  if (
    typeof summaryModel !== "string" ||
    !hasModel(installedModels(ctx), summaryModel)
  ) {
    skip(ctx, "Dream: the summary model is not on this Mac");
    return;
  }
  if (!resultBoolean(bridge(ctx, "embeddings.status"), "modelPulled")) {
    skip(ctx, "Dream: the embedding model is not on this Mac");
    return;
  }
  try {
    requireOk(
      send(ctx, "dream.start", {}, { ready: isDreamStartReady }),
      "dream.start"
    );
  } catch (error) {
    // Dream's own progress says whether it ran.
    if (!(error instanceof BridgeTimeoutError)) {
      throw error;
    }
  }
  let sawRunning = false;
  until(
    "Dream did not finish.",
    dreamWaitMs,
    () => {
      const status = bridge(ctx, "dream.status");
      const running = resultBoolean(status, "running");
      sawRunning ||= running;
      const state = dreamPollState(
        running,
        resultNumber(status, "done"),
        resultNumber(status, "total"),
        sawRunning
      );
      return state === "done" ? true : null;
    },
    dreamPollMs
  );
  const written = sqliteCount(
    ctx.journal,
    "SELECT count(*) FROM entry_summary WHERE length(summary) > 0;"
  );
  if (written !== 1) {
    throw new Error("Dream finished without a summary of the entry.");
  }
  pass(ctx, "Dream summarizes the entry");
}

/**
 * How many times Ollama has answered `/api/chat` with a 200, by its own log.
 * It writes a line such as
 * `[GIN] 2026/12/25 - 20:14:03 | 200 |  4.1s |  127.0.0.1 | POST  "/api/chat"`
 * once the whole reply is out.
 */
export function answeredChatCalls(log: string): number {
  return log.split("\n").filter((line) => answeredChatCall.test(line)).length;
}
const answeredChatCall =
  /^\[GIN\][^|]*\|\s*200\s*\|.*\|\s*POST\s+"\/api\/chat"/u;

/**
 * One message, sent the way the page sends it. The reply reaches the page as
 * window events, which automation cannot read, so Ollama's log says whether
 * the model answered.
 */
function checkChatMessage(ctx: Context): void {
  if (process.env.CHAT !== "1") {
    skip(ctx, "a Chat message: add CHAT=1 to send one");
    return;
  }
  // Chat asks for this exact name, so another build of the model won't do.
  if (!installedModels(ctx).includes(chatModel)) {
    skip(ctx, `a Chat message: ${chatModel} is not on this Mac`);
    return;
  }
  bridge(ctx, "lock.setIdleTimeout", { idleTimeoutMs });
  const before = answeredChatCalls(ollamaLog(ctx));
  try {
    requireOk(
      send(ctx, "chat.request", {
        body: JSON.stringify({ message: chatText }),
        headers: {
          "content-type": "application/json",
          "x-sage-model": chatModel,
          "x-sage-think": "0",
        },
        id: `smoke-${Date.now()}`,
        method: "POST",
        path: "/eve/v1/session",
      }),
      "chat.request"
    );
  } catch (error) {
    if (!(error instanceof BridgeTimeoutError)) {
      throw error;
    }
  }
  until("The model did not answer the Chat message.", replyWaitMs, () =>
    answeredChatCalls(ollamaLog(ctx)) > before ? true : null
  );
  pass(ctx, "Chat takes a message, and the model answers it");
}

function installedModels(ctx: Context): string[] {
  const models = resultField(bridge(ctx, "ollama.models"), "models");
  return Array.isArray(models)
    ? models.filter((name): name is string => typeof name === "string")
    : [];
}

function ollamaLog(ctx: Context): string {
  const file = join(ctx.journal, "ollama", "serve.log");
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

/** True when the journal's file, or its write-ahead log, holds `text`. */
export function journalFileHolds(journal: string, text: string): boolean {
  return ["app.db", "app.db-wal"].some((name) => {
    const file = join(journal, name);
    return existsSync(file) && readFileSync(file).includes(text);
  });
}

function sqliteCount(journal: string, sql: string): number {
  const result = spawnSync(
    "sqlite3",
    ["-readonly", join(journal, "app.db"), sql],
    { encoding: "utf8" }
  );
  if (result.status !== 0) {
    throw new Error("sqlite3 could not read the scratch journal.");
  }
  return Number(result.stdout.trim());
}

/** The ids of a `journal.list`, `journal.search`, or `chat.list` answer. */
export function rowIds(rows: unknown): number[] {
  if (!Array.isArray(rows)) {
    throw new Error("Sage's answer has no list in it.");
  }
  return rows.map((row) => {
    const id =
      row !== null && typeof row === "object"
        ? (row as { id?: unknown }).id
        : undefined;
    if (typeof id !== "number") {
      throw new Error("Sage's answer has a row with no id.");
    }
    return id;
  });
}

/** Today on this Mac, as an entry's date. */
export function localDay(now: Date): string {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

/** Sends a command and fails when Sage refuses it. */
function bridge(
  ctx: Context,
  command: AllowedCommand,
  payload: Record<string, unknown> = {}
): Record<string, unknown> {
  const response = send(ctx, command, payload);
  requireOk(response, command);
  return response;
}

/**
 * Sends a command that is not safe to send twice, then waits until
 * `lock.status` shows `field` as true. That also settles a lost answer.
 */
function settle(
  ctx: Context,
  command: "encryption.enable" | "lock.setPassword" | "lock.unlock",
  payload: Record<string, unknown>,
  field: "encrypted" | "passwordSet" | "unlocked"
): void {
  try {
    const response = send(ctx, command, payload);
    if (response.ok === false) {
      throw new Error(
        `${command} was refused: ${errorMessage(response) ?? "no reason given"}`
      );
    }
  } catch (error) {
    if (!(error instanceof BridgeTimeoutError)) {
      throw error;
    }
  }
  until(`${command} did not take.`, lockTimeoutMs, () =>
    resultBoolean(bridge(ctx, "lock.status"), field) ? true : null
  );
}

interface SendOptions {
  ready?: (response: Record<string, unknown>) => boolean;
}

/** Sends one command and returns its answer, refused or not. */
function send(
  ctx: Context,
  command: AllowedCommand,
  payload: Record<string, unknown> = {},
  options: SendOptions = {}
): Record<string, unknown> {
  if (!(allowedBridgeCommands as readonly string[]).includes(command)) {
    throw new Error(`make smoke-local does not send ${command}.`);
  }
  const repeats = repeatSafeCommands.has(command);
  for (let attempt = 1; ; attempt += 1) {
    ctx.requests += 1;
    try {
      return callBridge(
        ctx.automation,
        command,
        payload,
        `smoke-${command}-${Date.now()}-${ctx.requests}`,
        options.ready ?? isMatchingId,
        timeoutFor(command)
      );
    } catch (error) {
      if (!(error instanceof BridgeTimeoutError)) {
        throw error;
      }
      if (!repeats || attempt >= attempts) {
        // The original message quotes the last answer, which can hold text
        // from the journal. Only this one is printed.
        throw new BridgeTimeoutError(`Sage did not answer ${command}.`, {
          cause: error,
        });
      }
    }
  }
}

function timeoutFor(command: AllowedCommand): number {
  if (command === "embeddings.generate") {
    return embedTimeoutMs;
  }
  return repeatSafeCommands.has(command) ? attemptTimeoutMs : lockTimeoutMs;
}

/** Calls `probe` until it returns something other than null. */
function until<T>(
  failure: string,
  timeoutMs: number,
  probe: () => T | null,
  everyMs = pollMs
): T {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value !== null) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error(failure);
    }
    sleep(everyMs);
  }
}

function automate(ctx: Context, args: string[]): void {
  const result = spawnSync("native", ["automate", ...args], {
    cwd: ctx.automation.cwd,
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(
      `native automate ${args.join(" ")} failed: ${result.stderr || result.stdout}`
    );
  }
}

function pass(ctx: Context, what: string): void {
  console.log(`  ok    ${what}`);
  appendFileSync(ctx.results, "ok\n");
}

function skip(ctx: Context, what: string): void {
  console.log(`  skip  ${what}`);
  appendFileSync(ctx.results, "skip\n");
}

function resultField(response: Record<string, unknown>, key: string): unknown {
  return resultRecord(response)[key];
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0) {
    throw new Error(`${name} is not set.`);
  }
  return value;
}

function sleep(ms: number): void {
  spawnSync("sleep", [String(ms / 1000)]);
}

// `import.meta.main` needs Node 24.2, and the agent allows any Node 24.
const runDirectly =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (runDirectly) {
  const [, , stage] = process.argv;
  try {
    if (!isStage(stage)) {
      throw new Error(`usage: smoke-local.ts ${stages.join("|")}`);
    }
    main(stage);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
