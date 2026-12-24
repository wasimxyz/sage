import {
  ClientError,
  SessionNotActiveError,
  type SessionStreamEvent,
} from "eve/client";

import { historyTranscript } from "./chat-log.ts";
import { replyText } from "./reply-drafts.ts";

const historyContextPreamble =
  "The earlier conversation was restored after a session restart. Use it as context and do not quote it back wholesale.";
const omittedMarker = "_Earlier messages were omitted._\n\n";
const transcriptLimitBytes = 12 * 1024;
const turnSeparator = "\n\n";
const encoder = new TextEncoder();
// eve refuses a session that can no longer run: it ended (409
// session_not_active), an older eve built it (409 session_stranded), its
// history passed retention (410 session_expired), or the workflow store no
// longer has it (404 with no code, after the client's retries).
const endedSessionCodes = new Set([
  "session_expired",
  "session_not_active",
  "session_stranded",
]);
const notFoundMessages = new Set(["Session not found", "Session not found."]);

export function isEndedSessionError(error: unknown): boolean {
  // eve asks for a retry with session_not_ready. That session still runs.
  if (SessionNotActiveError.is(error)) {
    return error.code === "session_not_active";
  }
  if (ClientError.is(error)) {
    if (error.status === 404) {
      return notFoundMessages.has(error.message);
    }
    return (
      (error.status === 409 || error.status === 410) &&
      (endedSessionCodes.has(error.code) ||
        error.message === "The session is no longer active.")
    );
  }
  return (
    error instanceof Error &&
    error.message.includes("The session is no longer active.")
  );
}

/** The last message you sent from an open chat. */
export interface SentMessage {
  /** eve's name for the message. Null until the server takes it. */
  deliveryId: string | null;
  text: string;
}

/**
 * The text of `sent` while Sage has not answered it, or null. `events` are the
 * live session's.
 *
 * eve keeps a chat's stream open between messages, so an error can come long
 * after a reply. Only a message that is still waiting is sent again or put back
 * in the box. eve settles a message on the same line as its turn, when the
 * reply finishes or you stop it.
 *
 * eve settles a message whose reply failed too, but calls `onError` before it
 * publishes that event. So call this with the events Chat last rendered, as
 * `handleAgentError` does. With newer ones, a failed message would count as
 * answered and be lost.
 */
export function unansweredText(
  sent: SentMessage | null,
  events: readonly SessionStreamEvent[]
): string | null {
  if (sent === null) {
    return null;
  }
  const settled = events.some(
    (event) =>
      event.type === "delivery.settled" &&
      event.data.deliveryId === sent.deliveryId
  );
  return settled ? null : sent.text;
}

/**
 * Puts a message back in the box and forgets that it was sent. From then on it
 * is yours to change or send, so a later error must not send it again or write
 * over what you typed since.
 */
export function returnToBox(
  text: string,
  lastSent: { current: SentMessage | null },
  setText: (text: string) => void
): void {
  lastSent.current = null;
  setText(text);
}

/**
 * What Chat does with an error from eve. `unanswered` is the message still
 * waiting for an answer, and `resending` is the one a recovery is about to send
 * again.
 *
 * One failed send can reach Chat twice. eve calls `onError`, then rejects the
 * send with the same error. eve also rejects a send that is still on its way
 * when a recovery replaces its session. By then the recovery has the message,
 * so it must not go back in the box as well.
 */
export function agentErrorStep(
  error: unknown,
  unanswered: string | null,
  resending: string | null
): "ignore" | "recover" | "show" {
  if (unanswered !== null && unanswered === resending) {
    return "ignore";
  }
  return isEndedSessionError(error) ? "recover" : "show";
}

/**
 * What you and Sage said in the saved sessions, as Markdown turns, newest
 * kept when it runs past the limit. eve's transcript leaves out reasoning,
 * tool calls, and text Sage wrote on the way to a tool call. Sage's replies
 * hold only their `replyText`, since the events can be eve's own, draft and
 * tag included, or a chat saved before Chat dropped them.
 */
export function buildHistoryTranscript(
  events: readonly SessionStreamEvent[]
): string {
  const turns = historyTranscript(events).flatMap((message) => {
    const text = (
      message.role === "user" ? message.text : replyText(message.text)
    ).trim();
    if (text.length === 0) {
      return [];
    }
    return [`**${message.role === "user" ? "User" : "Assistant"}**\n${text}`];
  });
  if (turns.length === 0) {
    return "";
  }
  const joined = turns.join(turnSeparator);
  if (utf8ByteLength(joined) <= transcriptLimitBytes) {
    return joined;
  }
  return trimTranscriptToLimit(turns);
}

export function historyClientContext(
  events: readonly SessionStreamEvent[]
): string | undefined {
  const transcript = buildHistoryTranscript(events);
  if (transcript.length === 0) {
    return undefined;
  }
  return `${historyContextPreamble}\n\n${transcript}`;
}

function trimTranscriptToLimit(turns: readonly string[]): string {
  const markerBytes = utf8ByteLength(omittedMarker);
  const budget = Math.max(0, transcriptLimitBytes - markerBytes);
  const kept: string[] = [];
  let used = 0;
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const piece = turns[index];
    const separatorBytes = kept.length === 0 ? 0 : turnSeparator.length;
    const extra = utf8ByteLength(piece) + separatorBytes;
    if (kept.length > 0 && used + extra > budget) {
      break;
    }
    kept.unshift(piece);
    used += extra;
  }
  return `${omittedMarker}${kept.join(turnSeparator)}`;
}

function utf8ByteLength(text: string): number {
  return encoder.encode(text).byteLength;
}
