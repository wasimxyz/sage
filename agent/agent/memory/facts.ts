import { defineMemory, defineMemoryProvider } from "eve/memory";
import { byPrincipal } from "eve/memory/scope";
import { defineTool } from "eve/tools";
import { z } from "zod";

import { memoryFeatureEnabled } from "../lib/memory-feature";
import { heldSessions, recallForTurn, topicHits } from "../lib/recall";
import { readSageJson, sageFetch } from "../lib/sage";
import { todayFromEnv } from "../lib/when";

const defaultSearchLimit = 5;

// What each chat session holds, so a turn only asks for what is new.
const held = heldSessions();

const provider = defineMemoryProvider({
  recall: {
    // Before the first model call of each turn, Sage names the topic pages the
    // conversation mentions and the entries and chats close to the newest
    // message, and eve adds each as a record that stays for the rest of the
    // session. `recallForTurn` returns null on any failure, because a recall
    // that throws fails the turn.
    "turn.started": (ctx) =>
      recallForTurn(ctx, {
        enabled: memoryFeatureEnabled,
        fetchRecall: (body) =>
          sageFetch("/memory/recall", {
            body,
            headers: { "content-type": "application/json" },
            method: "POST",
          }),
        held,
        today: todayFromEnv,
      }),
  },
  async tools() {
    if (!(await memoryFeatureEnabled())) {
      return null;
    }
    return {
      search_memories: defineTool({
        description:
          "Search the pages the journal keeps on people, places, pets, and projects, by name or by meaning. Each result has a topic id such as topic-7, the name, and the page: the user's own sentences, each saying when it was written and, when more than one entry has it, how many, then the user's own notes. I and my in a line mean the user. A line's date is when it was written, not when it happened. To read the entries behind a line, use search_journal.",
        async execute({ query, limit }) {
          if (!(await memoryFeatureEnabled())) {
            return [];
          }
          const response = await sageFetch("/memory/topics/search", {
            body: JSON.stringify({ limit: limit ?? defaultSearchLimit, query }),
            headers: { "content-type": "application/json" },
            method: "POST",
          });
          return topicHits(
            await readSageJson(response, "Memories are not available.")
          );
        },
        inputSchema: z.object({
          limit: z.number().int().min(1).max(25).optional(),
          query: z.string().min(1),
        }),
      }),
    };
  },
});

export default defineMemory({
  description:
    "Pages about the people, places, pets, and projects in the journal, and the entries and chats close to what the user says.",
  provider,
  scope: byPrincipal,
});
