import assert from "node:assert/strict";
import test from "node:test";

import { TurnFailedError } from "eve/client";

import {
  formatChatSaveError,
  formatChatSendError,
  messageTooLongMessage,
} from "./chat-errors.ts";
import { ChatMessageTooLongError } from "./chat-relay.ts";
import { ChatNotListeningError } from "./chat-token.ts";

const downMessage = "The Chat agent isn't running.";

test("formatChatSendError maps a connection failure to the down copy", () => {
  assert.equal(
    formatChatSendError(
      new Error("connect ECONNREFUSED 127.0.0.1:2001"),
      downMessage
    ),
    downMessage
  );
});

test("formatChatSendError says why Chat is down when Sage held a request back", () => {
  assert.equal(
    formatChatSendError(new ChatNotListeningError(), downMessage),
    downMessage
  );
});

test("formatChatSendError says when a message is too long", () => {
  assert.equal(
    formatChatSendError(new ChatMessageTooLongError(), downMessage),
    messageTooLongMessage
  );
});

test("formatChatSendError does not call Chat down when a request is lost midway", () => {
  assert.equal(
    formatChatSendError(new TypeError("Load failed"), downMessage),
    "Could not send the message."
  );
});

test("formatChatSendError does not call Chat down when local AI drops a reply", () => {
  assert.equal(
    formatChatSendError(
      new TurnFailedError("turn_0", {
        code: "MODEL_CALL_FAILED",
        message: "A network request failed before completing (ECONNRESET).",
      }),
      downMessage
    ),
    "Could not send the message."
  );
});

test("formatChatSendError maps bridge lock and missing-row errors", () => {
  assert.equal(
    formatChatSendError(new Error("handler_failed: Locked"), downMessage),
    "Unlock the app first."
  );
  assert.equal(
    formatChatSendError(new Error("handler_failed: NotFound"), downMessage),
    "This chat could not be found."
  );
});

test("formatChatSendError does not expose other host or provider messages", () => {
  assert.equal(
    formatChatSendError(
      new Error("connect ETIMEDOUT 127.0.0.1:2001 with private details"),
      downMessage
    ),
    downMessage
  );
  assert.equal(
    formatChatSendError(
      new Error("provider details and private paths"),
      downMessage
    ),
    "Could not send the message."
  );
});

test("formatChatSaveError maps known errors and hides unknown messages", () => {
  assert.equal(
    formatChatSaveError(new Error("handler_failed: Locked")),
    "Unlock the app first."
  );
  assert.equal(
    formatChatSaveError(new Error("connect ECONNREFUSED /private/path")),
    "Could not save the chat."
  );
});
