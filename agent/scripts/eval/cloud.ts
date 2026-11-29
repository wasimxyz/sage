// The runner's side of the cloud: the prices and the spending ledger, which the
// judge owns (`agent/evals/lib/prices.ts` and `agent/evals/lib/ledger.ts`),
// and the checks that the judge and the simulated user can run before any
// local work.
//
// When the gateway's price list cannot be read (no network), the estimate
// falls back to the default prices below and says so.

import { tmpdir } from "node:os";

import {
  type ClaudeRun,
  claudeChildEnv,
  spawnClaude,
} from "../../evals/lib/claude-cli.ts";
import { totals } from "../../evals/lib/ledger.ts";
import { loadPrices, type ModelPrice } from "../../evals/lib/prices.ts";
import type { GatewaySimulatedUserSettings } from "../../evals/lib/schema.ts";
import {
  resolveSimulatedUser,
  type SimulatedUserOptions,
} from "../../evals/lib/simulated-user.ts";

export type { ModelPrice } from "../../evals/lib/prices.ts";

/** Used when the gateway's price list cannot be read. Per million tokens. */
export const DEFAULT_PRICE: ModelPrice = { inputPerM: 2, outputPerM: 10 };
export const DEFAULT_SIMULATED_USER_PRICE: ModelPrice = {
  inputPerM: 0.14,
  outputPerM: 0.5,
};

export interface PriceBook {
  /** Models that have the built-in default price. */
  defaulted: string[];
  prices: Record<string, ModelPrice>;
}

/**
 * Prices for the given models. A model the gateway does not list, or any
 * failure, gets the default price for its role and is named in `defaulted`.
 */
export async function loadPriceBook(
  models: { fallback: ModelPrice; id: string }[],
  cacheFile: string
): Promise<PriceBook> {
  const prices: Record<string, ModelPrice> = {};
  const defaulted: string[] = [];
  for (const model of models) {
    try {
      // biome-ignore lint/performance/noAwaitInLoops: two models, and one failing must not hide the other.
      const loaded = await loadPrices([model.id], { cacheFile });
      prices[model.id] = loaded[model.id] ?? model.fallback;
      if (loaded[model.id] === undefined) {
        defaulted.push(model.id);
      }
    } catch {
      prices[model.id] = model.fallback;
      defaulted.push(model.id);
    }
  }
  return { defaulted, prices };
}

/**
 * Why the simulated user cannot run, or undefined when it can. It reads what
 * the first call of a conversation would read: the providers the gateway
 * lists for the model, and the model's price. A sweep that runs conversations
 * asks this before any local work, because a simulated user that is not
 * available ends every conversation as `simulator-error`, and a night of
 * generation would be spent on conversations that never held.
 */
export async function simulatedUserProblem(
  settings: GatewaySimulatedUserSettings,
  runDir: string,
  deps: Pick<SimulatedUserOptions, "allowedProviders" | "loadPrices"> = {}
): Promise<string | undefined> {
  const resolved = await resolveSimulatedUser({ ...deps, runDir, settings });
  if (resolved.ok) {
    return undefined;
  }
  return `The simulated user cannot run, and this sweep runs conversations: ${resolved.reason}\nEvery conversation would end as a simulator error. Fix simulatedUser.gateway in the sweep file (providers, maxOutputPricePerM), or take conversations out of its tests.`;
}

/** The sweep's settled spending so far, in dollars. Zero before the ledger exists. */
export function spentUsd(runDir: string): number {
  try {
    return totals(runDir).spentUsd;
  } catch {
    return 0;
  }
}

/** How long `claude auth status` may take. */
const CLAUDE_STATUS_TIMEOUT_MS = 20_000;
const USE_GATEWAY =
  "or run on AI Gateway with CLOUD=gateway (an API key, billed per token).";

/** What `claude auth status --json` prints. Only the fields read here. */
interface ClaudeAuthStatus {
  authMethod?: unknown;
  loggedIn?: unknown;
}

/** Runs `claude auth status --json` with the environment a call gets. */
export function readClaudeStatus(): Promise<ClaudeRun> {
  return spawnClaude({
    args: ["auth", "status", "--json"],
    cwd: tmpdir(),
    env: claudeChildEnv(),
    input: "",
    signal: AbortSignal.timeout(CLAUDE_STATUS_TIMEOUT_MS),
  });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Why the judge and the simulated user cannot run on the Claude plan, or
 * undefined when they can: the `claude` CLI must start, and be signed in with
 * a Claude plan, not an API key. A plan run asks this where a gateway run
 * checks its key. The judge check, the first real calls, comes next.
 */
export async function claudeProblem(
  read: () => Promise<ClaudeRun> = readClaudeStatus
): Promise<string | undefined> {
  let run: ClaudeRun;
  try {
    run = await read();
  } catch (error) {
    return `The judge and the simulated user run on your Claude plan (cloud: claude), but the claude CLI could not start: ${messageOf(error)} Install Claude Code, ${USE_GATEWAY}`;
  }
  let status: ClaudeAuthStatus | undefined;
  try {
    status = JSON.parse(run.stdout) as ClaudeAuthStatus;
  } catch {
    status = undefined;
  }
  if (status === undefined || status === null || typeof status !== "object") {
    return `claude auth status printed no status (exit ${run.code ?? "signal"}), so the Claude plan cannot be checked. Run claude auth status in Terminal, ${USE_GATEWAY}`;
  }
  if (status.loggedIn !== true) {
    return `Claude Code is not signed in, so the judge and the simulated user cannot run on your Claude plan. Run claude auth login in Terminal, ${USE_GATEWAY}`;
  }
  if (status.authMethod !== "claude.ai") {
    const method =
      typeof status.authMethod === "string" ? status.authMethod : "unknown";
    return `Claude Code is signed in with ${method}, not a Claude plan, so the calls would not run on your plan. Run claude auth login in Terminal and choose your Claude account, ${USE_GATEWAY}`;
  }
  return undefined;
}
