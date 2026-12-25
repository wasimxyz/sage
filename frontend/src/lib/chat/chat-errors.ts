import { SessionFailedError, TurnFailedError } from "eve/client";

import { handlerErrorMessage } from "../handler-errors.ts";
import { ChatMessageTooLongError } from "./chat-relay.ts";
import { ChatNotListeningError } from "./chat-token.ts";

const unlockMessage = "Unlock the app first.";
const missingChatMessage = "This chat could not be found.";
export const messageTooLongMessage =
  "This message is too long to send. Shorten it, then try again.";
const lockedPattern = /journal is locked/iu;
const agentDownPattern =
  /Server returned 50[234]|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENOTFOUND|Failed to fetch|fetch failed/iu;

export function formatChatSaveError(error: unknown): string {
  return mapChatError(error, "Could not save the chat.");
}

export function formatChatSendError(
  error: unknown,
  downMessage: string
): string {
  if (error instanceof ChatMessageTooLongError) {
    return messageTooLongMessage;
  }
  if (isAgentDownError(error)) {
    return downMessage;
  }
  return mapChatError(error, "Could not send the message.");
}

function mapChatError(error: unknown, fallback: string): string {
  const message = handlerErrorMessage(error);
  if (message.includes("Locked") || lockedPattern.test(message)) {
    return unlockMessage;
  }
  if (message.includes("NotFound")) {
    return missingChatMessage;
  }
  return fallback;
}

function isAgentDownError(error: unknown): boolean {
  if (error instanceof ChatNotListeningError) {
    return true;
  }
  // Chat itself reported this failure, so it is running. The text can name a
  // connection Chat lost, such as ECONNRESET when local AI stops mid-reply.
  if (TurnFailedError.is(error) || SessionFailedError.is(error)) {
    return false;
  }
  if (typeof error === "object" && error !== null && "status" in error) {
    const { status } = error;
    if (status === 502 || status === 503 || status === 504) {
      return true;
    }
  }
  const message = handlerErrorMessage(error);
  return agentDownPattern.test(message);
}
