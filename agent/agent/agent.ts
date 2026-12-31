import { extractReasoningMiddleware, wrapLanguageModel } from "ai";
import { defineAgent, defineDynamic } from "eve";
import { createOllama } from "ollama-ai-provider-v2";
import { answerWithoutThinking, keepCutOffText } from "./lib/full-window";
import { createLocalAiFetch } from "./lib/local-ai";
import { assertLocalModel, localOllamaBaseURL } from "./lib/local-models";
import { dropReplyDrafts } from "./lib/reply-drafts";
import { packagedChat, sageOllamaPid } from "./lib/sage";

const fallbackModel = process.env.OLLAMA_MODEL ?? "qwen3.5:9b";
const contextWindow = Number(process.env.OLLAMA_CONTEXT_WINDOW ?? "32768");
// The Chat model picker tops out at the 262_144 entry in
// frontend/src/lib/chat/model-prefs.ts. The header is the untrusted side, so
// the agent never allocates a larger num_ctx than the picker can offer.
const MAX_CONTEXT_LENGTH = 262_144;
// The most tokens one reply may hold, its thinking included, as in Dream. A
// model can think in circles and never answer, and the context window does not
// end the reply of a model that Ollama runs with MLX. In 6,600 calls from the
// evals (2026-12-31), the longest reply that ended had 10,670 tokens.
const MAX_REPLY_TOKENS = 12_288;
const extractThinkTags = extractReasoningMiddleware({ tagName: "think" });

// Chat only talks to Ollama on this Mac. A non-loopback URL stops the agent.
const baseURL = localOllamaBaseURL(process.env.OLLAMA_BASE_URL);

// Packaged Chat sends prompts only to the Ollama that Sage started. `eve dev`
// may use another one, so it keeps the built-in fetch.
const localAiFetch = packagedChat()
  ? createLocalAiFetch(sageOllamaPid)
  : undefined;

const ollama = createOllama({ baseURL, fetch: localAiFetch });

interface SessionAuthCtx {
  session: {
    auth: { current?: { attributes?: Record<string, unknown> } | null };
  };
}

function modelIdFromContext(ctx: SessionAuthCtx): string {
  const value = ctx.session.auth.current?.attributes?.model;
  if (typeof value !== "string" || value.length === 0) {
    return fallbackModel;
  }
  return value.startsWith("ollama/") ? value.slice("ollama/".length) : value;
}

function thinkingFromContext(ctx: SessionAuthCtx): boolean {
  const value = ctx.session.auth.current?.attributes?.think;
  return value !== "0" && value !== "false";
}

function contextLengthFromContext(ctx: SessionAuthCtx): number {
  const value = ctx.session.auth.current?.attributes?.contextLength;
  if (typeof value !== "string" || value.length === 0) {
    return contextWindow;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return contextWindow;
  }
  return Math.min(Math.trunc(parsed), MAX_CONTEXT_LENGTH);
}

function ollamaChatModel(modelId: string) {
  return wrapLanguageModel({
    // The first one sees the stream last, after a <think> block has left the
    // text.
    middleware: [
      keepCutOffText,
      answerWithoutThinking,
      extractThinkTags,
      dropReplyDrafts,
    ],
    model: ollama(modelId),
  });
}

export default defineAgent({
  build: {
    externalDependencies: [
      "@sage/world-encrypted-local",
      "@sage/world-encrypted-local/spawn",
      "@workflow/world-local",
    ],
  },
  // Local models have small context windows: skip eve's default tools and
  // keep only the authored journal tools and memory search.
  defaultTools: false,
  experimental: {
    workflow: {
      // Sage keeps every transcript in SQLite. When a session ends, as when
      // you delete its chat, the Workflow store deletes the run's inputs,
      // outputs, and events. eve does this for private sessions anyway; 0
      // keeps it from depending on how eve classes a session. `eve dev` keeps
      // sessions in memory and does not use this store.
      retention: 0,
      world: "@sage/world-encrypted-local",
    },
  },
  // eve runs this before every model call. The model check stays outside
  // ctx.memo on purpose: a model removed or swapped for a cloud one between
  // calls is refused on the next call.
  model: defineDynamic(async (ctx) => {
    const tokens = contextLengthFromContext(ctx);
    const modelId = modelIdFromContext(ctx);
    // The header is the untrusted side: refuse a cloud or unpulled model
    // before any prompt leaves the agent.
    await assertLocalModel(baseURL, modelId, localAiFetch);
    return {
      model: ollamaChatModel(modelId),
      modelContextWindowTokens: tokens,
      modelOptions: {
        providerOptions: {
          ollama: {
            options: { num_ctx: tokens, num_predict: MAX_REPLY_TOKENS },
            think: thinkingFromContext(ctx),
          },
        },
      },
    };
  }),
});
