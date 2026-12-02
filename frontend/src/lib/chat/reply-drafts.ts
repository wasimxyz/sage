import type { EveMessage, SessionStreamEvent } from "eve/client";

const closingTag = "</think>";

/**
 * The reply in a model's text. With Thinking on, qwen3.5 sometimes writes a
 * draft reply, then a `</think>` with no opening tag, then the reply again.
 * Ollama has already split off the thinking, so the tag arrives as text. The
 * reply is the text after the last `</think>`, or, when nothing follows it,
 * the last piece with text in it. Text with no `</think>` comes back as it is.
 *
 * While a reply streams, Chat keeps showing the draft until the first words
 * after the tag arrive, then shows those instead. `agent/agent/lib/reply-drafts.ts`
 * has the same rule for the earlier replies the model reads.
 */
export function replyText(text: string): string {
  if (!text.includes(closingTag)) {
    return text;
  }
  const pieces = text.split(closingTag);
  for (let index = pieces.length - 1; index >= 0; index -= 1) {
    const piece = pieces[index]?.trim() ?? "";
    if (piece.length > 0) {
      return piece;
    }
  }
  return "";
}

const shown = new WeakMap<EveMessage, EveMessage>();

/**
 * The message as Chat shows it: each text part of Sage's holds only its
 * `replyText`. What you sent shows as you wrote it. A message with no
 * `</think>` comes back as itself, so its bubble does not draw again.
 */
export function shownMessage(message: EveMessage): EveMessage {
  if (message.role !== "assistant") {
    return message;
  }
  const known = shown.get(message);
  if (known !== undefined) {
    return known;
  }
  let changed = false;
  const parts = message.parts.map((part) => {
    if (part.type !== "text" || !part.text.includes(closingTag)) {
      return part;
    }
    changed = true;
    return { ...part, text: replyText(part.text) };
  });
  const result = changed ? { ...message, parts } : message;
  shown.set(message, result);
  return result;
}

/**
 * The event as Chat saves it: a finished text part of Sage's holds only its
 * `replyText`, so the chat search, Dream, `get_chat`, and the exported
 * transcript read only the reply. Every other event comes back as itself.
 * That includes streamed deltas, which a reopened chat replaces with the
 * finished part.
 */
export function savedEvent(event: SessionStreamEvent): SessionStreamEvent {
  if (event.type !== "content.completed") {
    return event;
  }
  const { data } = event as { data?: unknown };
  if (typeof data !== "object" || data === null) {
    return event;
  }
  const { kind, value } = data as { kind?: unknown; value?: unknown };
  if (
    kind !== "text" ||
    typeof value !== "string" ||
    !value.includes(closingTag)
  ) {
    return event;
  }
  const saved: unknown = {
    ...event,
    data: { ...data, value: replyText(value) },
  };
  return saved as SessionStreamEvent;
}
