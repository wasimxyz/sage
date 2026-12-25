import assert from "node:assert/strict";
import test from "node:test";

import {
  keepCutOffText,
  summarizeWithoutThinking,
} from "../agent/lib/full-window.ts";

type WrapStream = NonNullable<typeof keepCutOffText.wrapStream>;
type WrapGenerate = NonNullable<typeof keepCutOffText.wrapGenerate>;
type TransformParams = NonNullable<
  typeof summarizeWithoutThinking.transformParams
>;
type CallOptions = Parameters<TransformParams>[0]["params"];
type Part =
  Awaited<ReturnType<WrapStream>>["stream"] extends ReadableStream<infer P>
    ? P
    : never;
type Unified = Extract<Part, { type: "finish" }>["finishReason"]["unified"];

const usage = {
  inputTokens: {
    cacheRead: undefined,
    cacheWrite: undefined,
    noCache: 1,
    total: 1,
  },
  outputTokens: { reasoning: undefined, text: 1, total: 1 },
};

function finish(unified: Unified): Part {
  return {
    finishReason: { raw: unified, unified },
    type: "finish",
    usage,
  };
}

async function streamed(parts: Part[]): Promise<Part[]> {
  const wrapStream = keepCutOffText.wrapStream as WrapStream;
  const source = new ReadableStream<Part>({
    start(controller) {
      for (const part of parts) {
        controller.enqueue(part);
      }
      controller.close();
    },
  });
  const { stream } = await wrapStream({
    doStream: () => Promise.resolve({ stream: source }),
  } as unknown as Parameters<WrapStream>[0]);
  const seen: Part[] = [];
  for await (const part of stream as unknown as AsyncIterable<Part>) {
    seen.push(part);
  }
  return seen;
}

const text = (delta: string): Part => ({ delta, id: "1", type: "text-delta" });
const thinking = (delta: string): Part => ({
  delta,
  id: "2",
  type: "reasoning-delta",
});

test("text cut off by a full window counts as finished", async () => {
  const parts = [text("We talked "), text("about"), finish("length")];
  const out = await streamed(parts);
  assert.deepEqual(out.slice(0, 2), parts.slice(0, 2));
  assert.deepEqual(out[2], {
    finishReason: { raw: "length", unified: "other" },
    type: "finish",
    usage,
  });
});

test("a call cut off before any text keeps its reason, so eve tries again", async () => {
  for (const parts of [
    [finish("length")],
    [thinking("Let me think"), finish("length")],
    [thinking("Let me think"), text(" \n"), finish("length")],
  ]) {
    // biome-ignore lint/performance/noAwaitInLoops: each case reads its own stream.
    assert.deepEqual(await streamed(parts), parts);
  }
});

test("other finish reasons pass through", async () => {
  for (const reason of ["stop", "tool-calls", "content-filter"] as const) {
    const parts = [text("Hello."), finish(reason)];
    // biome-ignore lint/performance/noAwaitInLoops: each case reads its own stream.
    assert.deepEqual(await streamed(parts), parts);
  }
});

test("a call that does not stream follows the same rule", async () => {
  const wrapGenerate = keepCutOffText.wrapGenerate as WrapGenerate;
  const run = async (content: object[]) => {
    const result = await wrapGenerate({
      doGenerate: () =>
        Promise.resolve({
          content,
          finishReason: { raw: "length", unified: "length" },
        }),
    } as unknown as Parameters<WrapGenerate>[0]);
    return result.finishReason.unified;
  };
  assert.equal(await run([{ text: "Half a", type: "text" }]), "other");
  assert.equal(await run([{ text: "Hmm", type: "reasoning" }]), "length");
});

async function callWith(params: Partial<CallOptions>): Promise<CallOptions> {
  const transformParams =
    summarizeWithoutThinking.transformParams as TransformParams;
  return await transformParams({
    params: { prompt: [], ...params },
  } as unknown as Parameters<TransformParams>[0]);
}

test("a summary runs without thinking and keeps its window", async () => {
  const ollama = { options: { num_ctx: 8192 }, think: true };
  const summary = await callWith({
    providerOptions: { ollama },
    reasoning: "none",
  });
  assert.deepEqual(summary.providerOptions?.ollama, {
    options: { num_ctx: 8192 },
    think: false,
  });
  // A reply follows the Thinking switch.
  const reply = await callWith({ providerOptions: { ollama } });
  assert.deepEqual(reply.providerOptions?.ollama, ollama);
});
