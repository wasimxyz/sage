// The cloud models a sweep may name as a chat or summary model.
//
// Sage only ever runs models on this Mac. For an eval run, the runner can put a
// stand-in in front of its Ollama (`agent/scripts/eval/cloud-standin.ts`) that
// answers for the names listed here by calling the model where the sweep's
// `cloud` says: `claude -p` on the Claude plan, or AI Gateway. So a sweep can
// compare a local model with a cloud one on the same people. Only the eval
// runner reads this list. Nothing Sage ships refers to it.

import { apiPriceId } from "./prices.ts";

/** The names a sweep lists, as Claude Code names the models. */
export const CLOUD_MODELS: readonly string[] = [
  "claude-haiku-5-5",
  "claude-sonnet-5-6",
  "claude-opus-5-6",
];

/** True when `model` is a cloud model the stand-in answers for. */
export function isCloudModel(model: string): boolean {
  return CLOUD_MODELS.includes(model);
}

/**
 * The AI Gateway id of `model`, such as `anthropic/claude-haiku-5.5`. The
 * stand-in calls it on AI Gateway, and prices every call with it.
 */
export function cloudGatewayId(model: string): string {
  return apiPriceId(model);
}
