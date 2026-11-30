import assert from "node:assert/strict";
import test from "node:test";

import {
  isTopicMissing,
  nameTakenMessage,
  topicErrorMessage,
} from "./topic-errors.ts";

test("NameTaken reads as a plain sentence", () => {
  assert.equal(
    topicErrorMessage(new Error("handler_failed: NameTaken")),
    "Another topic already uses that name."
  );
  assert.equal(nameTakenMessage, "Another topic already uses that name.");
});

test("NameTaken maps the same from a bare name, a string, or a longer message", () => {
  assert.equal(topicErrorMessage("NameTaken"), nameTakenMessage);
  assert.equal(topicErrorMessage(new Error("NameTaken")), nameTakenMessage);
  assert.equal(
    topicErrorMessage(new Error("handler_failed: NameTaken (name: mom)")),
    nameTakenMessage
  );
});

test("an error name is matched whole, in its own case", () => {
  for (const message of [
    "handler_failed: NameTakenAgain",
    "handler_failed: nametaken",
    "handler_failed: The name was taken.",
  ]) {
    assert.notEqual(topicErrorMessage(new Error(message)), nameTakenMessage);
  }
});

test("TooManyChunks says there are too many changes", () => {
  assert.equal(
    topicErrorMessage(new Error("handler_failed: TooManyChunks")),
    "That is too many changes at once. Try fewer."
  );
});

test("TooLarge, NotFound, and InvalidRequest each read as a sentence", () => {
  assert.equal(
    topicErrorMessage(new Error("handler_failed: TooLarge")),
    "That text is too long."
  );
  assert.equal(
    topicErrorMessage(new Error("handler_failed: NotFound")),
    "That topic or line is gone."
  );
  assert.equal(
    topicErrorMessage(new Error("handler_failed: InvalidRequest")),
    "Sage could not use that. Check the text and try again."
  );
});

test("a locked or securing Sage says so", () => {
  assert.equal(
    topicErrorMessage(new Error("handler_failed: Sage is locked.")),
    "Sage is locked."
  );
  assert.equal(
    topicErrorMessage(new Error("handler_failed: Locked")),
    "Sage is locked."
  );
  assert.equal(
    topicErrorMessage(new Error("handler_failed: Securing")),
    "Sage is securing your journal. Try again in a moment."
  );
});

test("a message with its own sentence shows as it is, without the code", () => {
  assert.equal(
    topicErrorMessage(new Error("handler_failed: Local AI is not running.")),
    "Local AI is not running."
  );
});

test("an error with no message falls back to the sentence the caller gave", () => {
  assert.equal(
    topicErrorMessage(new Error("handler_failed: ")),
    "Could not save this topic."
  );
  assert.equal(topicErrorMessage(undefined), "Could not save this topic.");
  assert.equal(
    topicErrorMessage(null, "Could not add this topic."),
    "Could not add this topic."
  );
});

test("isTopicMissing is true only for NotFound", () => {
  assert.equal(isTopicMissing(new Error("handler_failed: NotFound")), true);
  assert.equal(isTopicMissing(new Error("handler_failed: NameTaken")), false);
  assert.equal(isTopicMissing(new Error("handler_failed: NotFoundish")), false);
  assert.equal(isTopicMissing(undefined), false);
});
