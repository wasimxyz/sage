import { handlerErrorMessage } from "./handler-errors.ts";

export const ollamaDownDreamMessage =
  "Local AI isn't running, so Sage can't Dream.";

export const ollamaDownDreamPrompt = "Start local AI so Sage can Dream.";

/** How a run that Stop Dream ended reports. It is not a failure. */
export const dreamStoppedMessage = "Dream stopped.";

/** Whether a Dream message says Stop Dream ended the run. */
export function isDreamStopped(error: unknown): boolean {
  return handlerErrorMessage(error) === dreamStoppedMessage;
}

export function formatDreamError(
  error: unknown,
  fallback = "Could not start dreaming."
): string {
  const message = handlerErrorMessage(error);
  if (message.includes("Local AI is not running")) {
    return ollamaDownDreamMessage;
  }
  return message.length > 0 ? message : fallback;
}
