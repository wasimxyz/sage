/**
 * The Claude plan backend of the judge and the simulated user: an AI SDK
 * language model that runs the `claude` CLI once per call (`claude -p`).
 *
 * Anthropic lets a person run the unmodified Claude Code binary from their own
 * scripts on their own plan. It does not allow the Agent SDK or the plan's
 * sign-in anywhere else. So this file only ever starts `claude`, and never
 * reads or passes on a token.
 *
 * Each call:
 *
 * - runs in an empty folder outside the repo, with `--safe-mode`, so no
 *   CLAUDE.md, AGENTS.md, plugin, hook, MCP server, or memory reaches it
 * - turns off every built-in tool (`--tools ""`). `--json-schema` adds the one
 *   tool Claude Code answers with.
 * - replaces Claude Code's system prompt with the call's own
 * - sends the prompt on stdin, its parts joined by a blank line
 * - keeps no session on disk (`--no-session-persistence`)
 * - gets only the environment `claudeChildEnv` lets through, so it signs in
 *   with the plan and never with an API key
 *
 * `claude -p` has no temperature setting, so calls run at Claude Code's
 * default. The output cap goes in `CLAUDE_CODE_MAX_OUTPUT_TOKENS`.
 *
 * Errors. A plan usage limit throws `ClaudePlanLimitError`, and a failed
 * sign-in throws `ClaudeSignInError`. Neither is retried. A busy or overloaded
 * service throws a retryable `APICallError`, so the grader's retries apply.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4GenerateResult,
  LanguageModelV4Prompt,
  SharedV4Warning,
} from "@ai-sdk/provider";
import { APICallError, RetryError } from "ai";

import type { ClaudeEffort } from "./schema.ts";

/** The `claude` CLI, found on PATH. */
export const CLAUDE_COMMAND = "claude";
/** What the prompt parts are joined with on stdin. The rubric hash covers it. */
export const CLAUDE_PART_JOIN = "\n\n";
/** Where a call's request is said to go, in errors. There is no URL. */
const REQUEST_URL = "claude -p";
const ERROR_TEXT_LIMIT = 300;

/**
 * The only variables a `claude` process gets: what it needs to find its
 * sign-in (HOME, USER), run (PATH, TMPDIR, locale), and reach the network
 * through a proxy or extra certificates. No API key, token, `ANTHROPIC_*`,
 * or `CLAUDE_*` setting gets through.
 */
const CHILD_ENV_NAMES = new Set([
  "HOME",
  "LANG",
  "LOGNAME",
  "NODE_EXTRA_CA_CERTS",
  "PATH",
  "SHELL",
  "SSL_CERT_DIR",
  "SSL_CERT_FILE",
  "TMPDIR",
  "USER",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "https_proxy",
  "http_proxy",
  "no_proxy",
]);
const LOCALE_PREFIX = "LC_";

export type Env = Record<string, string | undefined>;

/**
 * The environment of a `claude` process. Only the names above pass, then the
 * output cap, and no update checks or telemetry mid-run.
 */
export function claudeChildEnv(
  env: Env = process.env,
  maxOutputTokens?: number
): Record<string, string> {
  const child: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (
      value !== undefined &&
      (CHILD_ENV_NAMES.has(name) || name.startsWith(LOCALE_PREFIX))
    ) {
      child[name] = value;
    }
  }
  child.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
  if (maxOutputTokens !== undefined) {
    child.CLAUDE_CODE_MAX_OUTPUT_TOKENS = String(maxOutputTokens);
  }
  return child;
}

export interface ClaudeArgsInput {
  effort?: ClaudeEffort;
  model: string;
  /** The JSON schema of the answer, if the call wants one. */
  schema?: unknown;
  system: string;
}

/**
 * The last line of every call's system prompt. Claude Code adds today's real
 * date, the account's email, and its own environment to each call, even with
 * `--system-prompt` and `--safe-mode`, and no setting turns that off. The eval
 * pins its own date, so the model is told to go by the prompt. The rubric hash
 * covers this line.
 */
export const CLAUDE_CONTEXT_NOTE =
  "Claude Code adds today's date, an email address, and details of its environment to this conversation. They are not part of this task. Use only the dates and facts in this prompt.";

/** The arguments of one call. The prompt goes on stdin. */
export function claudeArgs(input: ClaudeArgsInput): string[] {
  return [
    "-p",
    "--output-format",
    "json",
    "--model",
    input.model,
    ...(input.effort === undefined ? [] : ["--effort", input.effort]),
    "--system-prompt",
    `${input.system}${CLAUDE_PART_JOIN}${CLAUDE_CONTEXT_NOTE}`,
    ...(input.schema === undefined
      ? []
      : ["--json-schema", JSON.stringify(input.schema)]),
    "--tools",
    "",
    "--safe-mode",
    "--strict-mcp-config",
    "--no-session-persistence",
    "--disable-slash-commands",
  ];
}

/** The plan's usage limit is reached. Later calls would fail the same way. */
export class ClaudePlanLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClaudePlanLimitError";
  }
}

/** Claude Code is not signed in, or its sign-in expired. */
export class ClaudeSignInError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClaudeSignInError";
  }
}

/**
 * The ways Claude Code says the plan can't take more calls: a session, weekly,
 * model, spend, or team limit ("You've hit your weekly limit", "You've reached
 * your Fable limit", "hit your team's shared budget"), or usage credits that
 * ran out or are needed.
 */
const planLimitPattern =
  /(?:hit|reached) your [\w' .-]*?(?:limit|budget)|usage limit|limit reached|out of (?:extra )?usage|usage credits/iu;
const signInPattern =
  /failed to authenticate|not logged in|please run \/login|oauth|invalid api key|sign(?:ed)? in/iu;
/** A busy or broken service, worth a retry. Status codes come from `api_error_status`, never from the text. */
const busyPattern =
  /overloaded|temporarily|rate.?limit|too many requests|timed? ?out|econnreset|socket|network|service unavailable|internal server error|bad gateway/iu;

function errorsIn(error: unknown, depth = 0): unknown[] {
  if (error === undefined || error === null || depth > 4) {
    return [];
  }
  const found: unknown[] = [error];
  if (RetryError.isInstance(error)) {
    for (const inner of error.errors) {
      found.push(...errorsIn(inner, depth + 1));
    }
  }
  if (error instanceof Error && error.cause !== undefined) {
    found.push(...errorsIn(error.cause, depth + 1));
  }
  return found;
}

/** The plan-limit error inside what a call threw, after retries. */
export function planLimitIn(error: unknown): ClaudePlanLimitError | undefined {
  return errorsIn(error).find(
    (item): item is ClaudePlanLimitError => item instanceof ClaudePlanLimitError
  );
}

/** What `claude -p --output-format json` prints. Only the fields this file reads. */
export interface ClaudeResult {
  api_error_status?: number | null;
  errors?: string[];
  is_error?: boolean;
  result?: string;
  structured_output?: unknown;
  subtype?: string;
  total_cost_usd?: number;
  type?: string;
  usage?: {
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
    input_tokens?: number;
    output_tokens?: number;
    output_tokens_details?: { thinking_tokens?: number };
  };
}

export interface ClaudeRun {
  code: number | null;
  stderr: string;
  stdout: string;
}

export interface ClaudeSpawnInput {
  args: string[];
  /** The program to start. Always `claude`, except in this file's own tests. */
  command?: string;
  cwd: string;
  env: Record<string, string>;
  input: string;
  /** How long an aborted process gets to exit before SIGKILL. Tests lower it. */
  killGraceMs?: number;
  signal?: AbortSignal;
}

/** Starts `claude`. Tests replace it. */
export type ClaudeSpawn = (input: ClaudeSpawnInput) => Promise<ClaudeRun>;

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException("The call was aborted.", "AbortError");
}

/** How long an aborted `claude` gets to exit after SIGTERM, before SIGKILL. */
const KILL_GRACE_MS = 5000;

/**
 * Runs `claude` with the prompt on stdin. An abort sends SIGTERM to that one
 * process, the only one this function started, and SIGKILL if it is still
 * running after `KILL_GRACE_MS`. It rejects with the abort's reason once the
 * process has exited, so the caller's `claude` slot is free only when the
 * process is gone.
 */
export const spawnClaude: ClaudeSpawn = (input) =>
  new Promise((resolve, reject) => {
    if (input.signal?.aborted === true) {
      reject(abortReason(input.signal));
      return;
    }
    const child = spawn(input.command ?? CLAUDE_COMMAND, input.args, {
      cwd: input.cwd,
      env: input.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let aborted = false;
    let killTimer: NodeJS.Timeout | undefined;
    const onAbort = (): void => {
      if (settled || aborted) {
        return;
      }
      aborted = true;
      child.kill("SIGTERM");
      killTimer = setTimeout(() => {
        child.kill("SIGKILL");
      }, input.killGraceMs ?? KILL_GRACE_MS);
    };
    input.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      if (settled) {
        return;
      }
      settled = true;
      input.signal?.removeEventListener("abort", onAbort);
      reject(
        error.code === "ENOENT"
          ? new Error(
              "The claude CLI is not on PATH. Install Claude Code, or set cloud: gateway in the sweep file.",
              { cause: error }
            )
          : error
      );
    });
    child.on("close", (code) => {
      clearTimeout(killTimer);
      if (settled) {
        return;
      }
      settled = true;
      input.signal?.removeEventListener("abort", onAbort);
      if (aborted && input.signal !== undefined) {
        reject(abortReason(input.signal));
        return;
      }
      resolve({ code, stderr, stdout });
    });
    // A process that exits before reading its prompt closes stdin early.
    child.stdin.on("error", () => undefined);
    child.stdin.end(input.input);
  });

let sharedCwd: string | undefined;

/** An empty folder outside the repo, made once per process and removed at exit. */
function emptyCwd(): string {
  if (sharedCwd === undefined) {
    const dir = mkdtempSync(join(tmpdir(), "sage-eval-claude-"));
    sharedCwd = dir;
    process.once("exit", () => {
      rmSync(dir, { force: true, recursive: true });
    });
  }
  return sharedCwd;
}

function shorten(text: string): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length > ERROR_TEXT_LIMIT
    ? `${flat.slice(0, ERROR_TEXT_LIMIT)}…`
    : flat;
}

/** Splits the prompt into the system text and the user's text parts. */
export function promptText(prompt: LanguageModelV4Prompt): {
  system: string;
  user: string;
} {
  let system: string | undefined;
  const parts: string[] = [];
  for (const message of prompt) {
    if (message.role === "system") {
      system =
        system === undefined
          ? message.content
          : `${system}\n\n${message.content}`;
    } else if (message.role === "user") {
      for (const part of message.content) {
        if (part.type !== "text") {
          throw new Error("The claude backend sends text only.");
        }
        parts.push(part.text);
      }
    } else {
      throw new Error(
        `The claude backend sends one user message, not ${message.role} messages.`
      );
    }
  }
  if (system === undefined || system.trim().length === 0) {
    throw new Error(
      "The claude backend needs a system prompt, or Claude Code would use its own."
    );
  }
  if (parts.length === 0) {
    throw new Error("The claude backend needs a user message.");
  }
  return { system, user: parts.join(CLAUDE_PART_JOIN) };
}

function parseResult(stdout: string): ClaudeResult | undefined {
  const trimmed = stdout.trim();
  const candidates = [trimmed, trimmed.slice(trimmed.lastIndexOf("\n{") + 1)];
  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (
        parsed !== null &&
        typeof parsed === "object" &&
        !Array.isArray(parsed)
      ) {
        return parsed as ClaudeResult;
      }
    } catch {
      // Try the last line next.
    }
  }
  return undefined;
}

function failureText(result: ClaudeResult): string {
  const text = [result.result, ...(result.errors ?? [])]
    .filter(
      (item): item is string => typeof item === "string" && item.length > 0
    )
    .join("; ");
  return text.length > 0
    ? text
    : `claude -p failed (${result.subtype ?? "no subtype"})`;
}

function busyError(message: string, statusCode?: number): APICallError {
  return new APICallError({
    isRetryable: true,
    message,
    requestBodyValues: undefined,
    statusCode,
    url: REQUEST_URL,
  });
}

/** Throws the error a failed call stands for. */
function throwFailure(result: ClaudeResult): never {
  const text = failureText(result);
  const message = `Claude Code: ${shorten(text)}`;
  if (planLimitPattern.test(text)) {
    throw new ClaudePlanLimitError(message);
  }
  if (signInPattern.test(text)) {
    throw new ClaudeSignInError(
      `${message}. Run claude auth login in Terminal.`
    );
  }
  const status = result.api_error_status ?? undefined;
  if (
    (status !== undefined && (status === 429 || status >= 500)) ||
    busyPattern.test(text)
  ) {
    throw busyError(message, status);
  }
  throw new Error(message);
}

function usageOf(result: ClaudeResult): LanguageModelV4GenerateResult["usage"] {
  const usage = result.usage ?? {};
  const noCache = usage.input_tokens ?? 0;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  return {
    inputTokens: {
      cacheRead,
      cacheWrite,
      noCache,
      total: noCache + cacheRead + cacheWrite,
    },
    outputTokens: {
      reasoning: usage.output_tokens_details?.thinking_tokens,
      text: undefined,
      total: usage.output_tokens ?? 0,
    },
    // The SDK keeps `raw` on the usage of an answer in the wrong format too,
    // where there is no provider metadata, so the cost goes here as well.
    raw: {
      costUsd:
        typeof result.total_cost_usd === "number"
          ? result.total_cost_usd
          : null,
    },
  };
}

function warningsOf(options: LanguageModelV4CallOptions): SharedV4Warning[] {
  const warnings: SharedV4Warning[] = [];
  if (options.temperature !== undefined) {
    warnings.push({
      details: "claude -p has no temperature setting.",
      feature: "temperature",
      type: "unsupported",
    });
  }
  return warnings;
}

export interface ClaudeCliModelOptions {
  /** The working folder. Defaults to an empty temp folder. */
  cwd?: string;
  /** How hard the model thinks (`--effort`). */
  effort?: ClaudeEffort;
  /** The environment the child's is built from. Tests replace it. */
  env?: Env;
  /** The full model name, such as `claude-sonnet-5-5`. */
  model: string;
  /** Starts `claude`. Tests replace it. */
  spawn?: ClaudeSpawn;
}

/** A language model that answers each call with one `claude -p` run. */
export function createClaudeCliModel(
  options: ClaudeCliModelOptions
): LanguageModelV4 {
  const run = options.spawn ?? spawnClaude;
  return {
    doGenerate: async (call) => {
      const { system, user } = promptText(call.prompt);
      const schema =
        call.responseFormat?.type === "json"
          ? call.responseFormat.schema
          : undefined;
      const args = claudeArgs({
        effort: options.effort,
        model: options.model,
        schema,
        system,
      });
      const output = await run({
        args,
        cwd: options.cwd ?? emptyCwd(),
        env: claudeChildEnv(options.env, call.maxOutputTokens),
        input: user,
        signal: call.abortSignal,
      });
      const result = parseResult(output.stdout);
      if (result === undefined) {
        const detail = shorten(output.stderr || output.stdout) || "no output";
        throw busyError(
          `Claude Code printed no result (exit ${output.code ?? "signal"}): ${detail}`
        );
      }
      const outOfRetries =
        result.subtype === "error_max_structured_output_retries";
      if (result.is_error === true && !outOfRetries) {
        throwFailure(result);
      }
      // Without a structured answer, the text goes back as it is, and the
      // grader's schema check reports that no object came back, as it does
      // for a gateway answer in the wrong shape.
      const text =
        result.structured_output === undefined
          ? (result.result ?? (result.errors ?? []).join("; "))
          : JSON.stringify(result.structured_output);
      return {
        content: [{ text, type: "text" }],
        finishReason: { raw: result.subtype, unified: "stop" },
        providerMetadata: {
          claude: {
            costUsd:
              typeof result.total_cost_usd === "number"
                ? result.total_cost_usd
                : null,
          },
        },
        usage: usageOf(result),
        warnings: warningsOf(call),
      };
    },
    doStream: () => {
      throw new Error("The claude backend does not stream.");
    },
    modelId: options.model,
    provider: "claude-cli",
    specificationVersion: "v4",
    supportedUrls: {},
  };
}
