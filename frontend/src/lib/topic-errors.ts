import { handlerErrorMessage, rawHandlerError } from "./handler-errors.ts";

export const nameTakenMessage = "Another topic already uses that name.";

// The native side reports the name of the error. The names are matched whole
// and in their own case.
const nameTakenPattern = /\bNameTaken\b/u;
const tooManyPattern = /\bTooManyChunks\b/u;
const tooLargePattern = /\bTooLarge\b/u;
const missingPattern = /\bNotFound\b/u;
const invalidPattern = /\bInvalidRequest\b/u;
const lockedPattern = /\bLocked\b|Sage is locked/u;
const securingPattern = /\bSecuring\b/u;

/** True when the topic or line is gone, so the open pane has nothing to show. */
export function isTopicMissing(error: unknown): boolean {
  return missingPattern.test(rawHandlerError(error));
}

/**
 * What to tell you when a Topics command fails, in plain words. A name the
 * native side reports with no sentence of its own never reaches the screen.
 */
export function topicErrorMessage(
  error: unknown,
  fallback = "Could not save this topic."
): string {
  const raw = rawHandlerError(error);
  if (nameTakenPattern.test(raw)) {
    return nameTakenMessage;
  }
  if (tooManyPattern.test(raw)) {
    return "That is too many changes at once. Try fewer.";
  }
  if (tooLargePattern.test(raw)) {
    return "That text is too long.";
  }
  if (missingPattern.test(raw)) {
    return "That topic or line is gone.";
  }
  if (lockedPattern.test(raw)) {
    return "Sage is locked.";
  }
  if (securingPattern.test(raw)) {
    return "Sage is securing your journal. Try again in a moment.";
  }
  if (invalidPattern.test(raw)) {
    return "Sage could not use that. Check the text and try again.";
  }
  const message = handlerErrorMessage(error);
  return message.length > 0 ? message : fallback;
}
