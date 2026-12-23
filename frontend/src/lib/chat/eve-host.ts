import type { ChatAgentStatusKind } from "@/bridge";

export const packagedEveHost = "http://127.0.0.1:2001";

const loopbackOrigin = /^http:\/\/127\.0\.0\.1:\d{1,5}$/u;

/**
 * The Chat address a packaged build uses. Sage Local is built with
 * `VITE_SAGE_CHAT_ORIGIN=http://127.0.0.1:2002`. Anything that isn't a
 * loopback origin with a port, or no value at all, keeps the release address,
 * so a stray variable can never point Chat at another host.
 */
export function packagedHostFor(configured: unknown): string {
  return typeof configured === "string" && loopbackOrigin.test(configured)
    ? configured
    : packagedEveHost;
}

export const eveHealthPollMs = 4000;
export const eveStartupPollMs = 250;
export const eveStartupGraceMs = 8000;
/** How long one health check may take, its body included. */
export const eveHealthTimeoutMs = 5000;

const packagedDownMessage = "Sage could not start the Chat agent.";

const devDownMessage =
  "The Chat agent isn't running. Start it with npm --prefix agent run dev.";

export type AgentHealth =
  | { kind: "checking" }
  | { kind: "down"; message: string }
  | { kind: "ready" };

/** The `chat.agent` status, or null where Sage owns no port of its own. */
export type SidecarStatus = ChatAgentStatusKind | null;

export interface AgentHealthInput {
  downMessage: string;
  graceMs?: number;
  healthOk: boolean;
  nowMs: number;
  sidecar: SidecarStatus;
  startedAtMs: number;
}

/**
 * True when a health check goes to Sage's own server. In a packaged build,
 * `chat.agent` reports `ready` only while the server Sage started holds the
 * port. Asking only then means the web view opens no connection to another
 * program, so keep this check ahead of the request. `sidecar` is null in
 * `make dev`, where the agent starts on its own.
 */
export function shouldAskHealth(sidecar: SidecarStatus): boolean {
  return sidecar === null || sidecar === "ready";
}

/**
 * A packaged build is ready only when `chat.agent` reports `ready` and health
 * answers `{ "ok": true }`. Health is public, so another program bound to 2001
 * can answer it; the status is what proves Sage's own server holds the port.
 * `sidecar` is null in `make dev`, where the agent starts on its own and
 * health decides.
 */
export function agentHealthDecision(input: AgentHealthInput): AgentHealth {
  const { sidecar } = input;
  if (sidecar !== null && sidecar !== "ready" && sidecar !== "starting") {
    return { kind: "down", message: input.downMessage };
  }
  if (input.healthOk && sidecar !== "starting") {
    return { kind: "ready" };
  }
  const graceMs = input.graceMs ?? eveStartupGraceMs;
  if (sidecar !== null && input.nowMs - input.startedAtMs < graceMs) {
    return { kind: "checking" };
  }
  return { kind: "down", message: input.downMessage };
}

export function sameAgentHealth(
  left: AgentHealth,
  right: AgentHealth
): boolean {
  if (left.kind !== right.kind) {
    return false;
  }
  if (left.kind === "down" && right.kind === "down") {
    return left.message === right.message;
  }
  return true;
}

export function eveHost(): string {
  return import.meta.env.DEV
    ? ""
    : packagedHostFor(import.meta.env.VITE_SAGE_CHAT_ORIGIN);
}

export function withChatAuthorization(
  headers: Record<string, string>,
  token: string
): Record<string, string> {
  return {
    ...headers,
    authorization: `Bearer ${token}`,
  };
}

export function eveHealthUrl(): string {
  return `${eveHost()}/eve/v1/health`;
}

export function agentDownMessage(packagedMessage?: string): string {
  if (import.meta.env.DEV) {
    return devDownMessage;
  }
  if (packagedMessage !== undefined && packagedMessage.length > 0) {
    return packagedMessage;
  }
  return packagedDownMessage;
}

export function isEveHealthOk(body: unknown): boolean {
  return (
    typeof body === "object" &&
    body !== null &&
    "ok" in body &&
    (body as { ok: unknown }).ok === true
  );
}
