import { handlerErrorMessage } from "./handler-errors.ts";

// The name the core gives a body over its 1 MiB limit, matched whole and in
// its own case.
const tooLargePattern = /\bTooLarge\b/u;
// An error name alone, such as `SqliteWriteFailed`, tells the person nothing.
const bareNamePattern = /^[A-Za-z]+$/u;

export const couldNotSaveEntry = "Could not save this entry.";
export const entryTooLong =
  "This entry is too long to save. Shorten it, and Sage will save it.";
/** Shown when a way out of the open entry stops because its save failed. */
export const entryKeptOpen = "This entry did not save, so Sage kept it open.";

/** What to tell the person when the open entry's save fails. */
export function saveFailureMessage(error: unknown): string {
  const message = handlerErrorMessage(error);
  if (tooLargePattern.test(message)) {
    return entryTooLong;
  }
  if (message.length === 0 || bareNamePattern.test(message)) {
    return couldNotSaveEntry;
  }
  return message;
}
