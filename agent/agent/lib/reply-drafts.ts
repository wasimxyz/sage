import type { LanguageModelMiddleware } from "ai";

const closingTag = "</think>";
// A stray tag starts a line. One inside a sentence is the model writing about it.
const strayTag = /(?:^|\n)[ \t]*<\/think>/u;

/**
 * The reply in a model's text. With Thinking on, qwen3.5 sometimes writes a
 * draft reply, then a `</think>` with no opening tag, then the reply again.
 * Ollama has already split off the thinking, so the tag arrives as text. The
 * reply is the text after the last `</think>` that starts a line, or, when
 * nothing follows it, the last piece with text in it. Other text comes back
 * as it is.
 *
 * `frontend/src/lib/chat/reply-drafts.ts` has the same rule for what Chat
 * shows and saves.
 */
export function replyText(text: string): string {
  if (!(text.includes(closingTag) && strayTag.test(text))) {
    return text;
  }
  const pieces = text.split(strayTag);
  for (let index = pieces.length - 1; index >= 0; index -= 1) {
    const piece = pieces[index]?.trim() ?? "";
    if (piece.length > 0) {
      return piece;
    }
  }
  return "";
}

type CallOptions = Parameters<
  NonNullable<LanguageModelMiddleware["transformParams"]>
>[0]["params"];
type PromptMessage = CallOptions["prompt"][number];

function withoutDrafts(message: PromptMessage): PromptMessage {
  if (message.role !== "assistant") {
    return message;
  }
  return {
    ...message,
    content: message.content.map((part) =>
      part.type === "text" ? { ...part, text: replyText(part.text) } : part
    ),
  };
}

/**
 * Before each model call, keeps only `replyText` in Sage's earlier replies.
 * eve keeps each reply as the model streamed it, draft and tag included, but
 * Chat shows only the reply, so the model reads what you saw.
 */
export const dropReplyDrafts: LanguageModelMiddleware = {
  specificationVersion: "v4",
  transformParams: ({ params }) =>
    Promise.resolve({ ...params, prompt: params.prompt.map(withoutDrafts) }),
};
