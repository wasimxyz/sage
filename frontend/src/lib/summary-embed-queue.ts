import {
  type ChatIndexQueue,
  createChatIndexQueue,
} from "./chat/chat-index-queue.ts";

/**
 * Embeds entry summaries again, one at a time, once `after` settles. It is the
 * same queue Chat's message index uses, with its own waiting set and its own
 * run, so it never holds up the entries or the chats. A summary that is done
 * can be queued again, and one that is already waiting is left where it is.
 */
export type SummaryEmbedQueue = ChatIndexQueue;

/**
 * `embed` makes a new vector from a summary Sage already stores, with no
 * summary model. Only Ollama stopping a run calls `onOllamaDown`. A summary
 * that fails for another reason, such as one Dream replaced or a delete
 * removed, is skipped, because the next one can still work.
 */
export function createSummaryEmbedQueue(options: {
  embed: (entryId: number) => Promise<unknown>;
  onOllamaDown: () => void;
}): SummaryEmbedQueue {
  return createChatIndexQueue({
    generate: async (entryId) => {
      await options.embed(entryId);
      return { more: false };
    },
    onOllamaDown: options.onOllamaDown,
  });
}
