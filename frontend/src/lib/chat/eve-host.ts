import type { ChatAgentStatusKind } from "@/bridge";
import { chatRelayOrigin } from "./chat-relay.ts";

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
 * True when there is a server to ask. In a packaged build, `chat.agent` reports
 * `ready` only while the server Sage started holds the port, and Sage sends a
 * health check only then. `sidecar` is null in `make dev`, where the agent
 * starts on its own.
 */
export function shouldAskHealth(sidecar: SidecarStatus): boolean {
  return sidecar === null || sidecar === "ready";
}

/**
 * A packaged build is ready only when `chat.agent` reports `ready` and health
 * answers `{ "ok": true }`. The status proves Sage's own server holds the port,
 * and health says that the server answers.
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

/** `make dev` uses the Vite proxy. A packaged page sends through Sage. */
export function eveHost(): string {
  return import.meta.env.DEV ? "" : chatRelayOrigin;
}

/** Adds the token in `make dev`. It is empty in a packaged app. */
export function withChatAuthorization(
  headers: Record<string, string>,
  token: string
): Record<string, string> {
  if (token === "") {
    return headers;
  }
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
