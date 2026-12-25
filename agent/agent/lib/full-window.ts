import type { LanguageModelMiddleware } from "ai";

type StreamResult = Awaited<
  ReturnType<NonNullable<LanguageModelMiddleware["wrapStream"]>>
>;
type StreamPart =
  StreamResult["stream"] extends ReadableStream<infer Part> ? Part : never;
type FinishReason = Extract<StreamPart, { type: "finish" }>["finishReason"];

/**
 * Ollama stops a reply with `length` when the context window is full. eve then
 * asks the model to continue, up to twice, and saves each piece as a reply of
 * its own. Chat, search, and export would show one reply as several, split in
 * the middle of a sentence, and the window is still full. eve also refuses a
 * summary that ends this way, which fails the message you sent. So text that
 * was cut off counts as finished. A call that wrote no text keeps its reason,
 * and eve tries that one again.
 */
function finishedWithText(
  reason: FinishReason,
  wroteText: boolean
): FinishReason {
  return wroteText && reason.unified === "length"
    ? { ...reason, unified: "other" }
    : reason;
}

export const keepCutOffText: LanguageModelMiddleware = {
  specificationVersion: "v4",
  wrapGenerate: async ({ doGenerate }) => {
    const result = await doGenerate();
    const wroteText = result.content.some(
      (part) => part.type === "text" && part.text.trim().length > 0
    );
    return {
      ...result,
      finishReason: finishedWithText(result.finishReason, wroteText),
    };
  },
  wrapStream: async ({ doStream }) => {
    const { stream, ...rest } = await doStream();
    let wroteText = false;
    return {
      ...rest,
      stream: stream.pipeThrough(
        new TransformStream<StreamPart, StreamPart>({
          transform(part, controller) {
            if (part.type === "text-delta") {
              wroteText ||= part.delta.trim().length > 0;
            }
            controller.enqueue(
              part.type === "finish"
                ? {
                    ...part,
                    finishReason: finishedWithText(
                      part.finishReason,
                      wroteText
                    ),
                  }
                : part
            );
          },
        })
      ),
    };
  },
};

/**
 * eve turns reasoning off when it summarizes a long chat, but Sage's Thinking
 * switch travels as an Ollama option, which wins. A summary starts with the
 * window nearly full, so thinking can use up what is left before any text.
 */
export const summarizeWithoutThinking: LanguageModelMiddleware = {
  specificationVersion: "v4",
  transformParams: ({ params }) =>
    Promise.resolve(
      params.reasoning === "none"
        ? {
            ...params,
            providerOptions: {
              ...params.providerOptions,
              ollama: { ...params.providerOptions?.ollama, think: false },
            },
          }
        : params
    ),
};
