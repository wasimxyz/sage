import type { LanguageModelMiddleware } from "ai";

type StreamResult = Awaited<
  ReturnType<NonNullable<LanguageModelMiddleware["wrapStream"]>>
>;
type StreamPart =
  StreamResult["stream"] extends ReadableStream<infer Part> ? Part : never;
type FinishReason = Extract<StreamPart, { type: "finish" }>["finishReason"];

/**
 * Ollama stops a reply with `length` when the context window is full or the
 * reply reaches `MAX_REPLY_TOKENS`. eve then asks the model to continue, up to
 * twice, and saves each piece as a reply of its own. Chat, search, and export
 * would show one reply as several, split in the middle of a sentence. eve also
 * refuses a summary that ends this way, which fails the message you sent. So
 * text that was cut off counts as finished. A call that wrote no text keeps its
 * reason, and eve asks once more, as `answerWithoutThinking` explains.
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
 * Two of eve's calls ask for less reasoning, but Sage's Thinking switch travels
 * as an Ollama option, which wins. So this turns Thinking off for both:
 *
 * - `none`: a summary of a long chat. It starts with the window nearly full, so
 *   thinking can use up what is left before any text.
 * - `low`: the second try after a reply was cut off before any text. The model
 *   used the whole reply to think, and could do the same again.
 */
export const answerWithoutThinking: LanguageModelMiddleware = {
  specificationVersion: "v4",
  transformParams: ({ params }) =>
    Promise.resolve(
      params.reasoning === "none" || params.reasoning === "low"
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
