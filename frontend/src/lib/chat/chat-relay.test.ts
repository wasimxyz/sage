import assert from "node:assert/strict";
import test from "node:test";

import {
  ChatMessageTooLongError,
  type ChatRelayBridge,
  type ChatRelayRequest,
  type ChatRelayResponse,
  chatMessageTooLong,
  chatRelayOrigin,
  createChatRelayFetch,
  installChatRelay,
} from "./chat-relay.ts";

function fakeCore({ refuse = false }: { refuse?: boolean } = {}) {
  const cancelled: string[] = [];
  const sent: ChatRelayRequest[] = [];
  const core = {
    allCancelled: 0,
    cancelled,
    data: (_event: { data: string; id: string }) => undefined as unknown,
    end: (_event: { id: string; ok: boolean }) => undefined as unknown,
    response: (_event: ChatRelayResponse) => undefined as unknown,
    sent,
  };
  const bridge: ChatRelayBridge = {
    cancel: (id) => {
      cancelled.push(id);
      return Promise.resolve();
    },
    cancelAll: () => {
      core.allCancelled += 1;
      return Promise.resolve();
    },
    onData: (callback) => {
      core.data = callback;
    },
    onEnd: (callback) => {
      core.end = callback;
    },
    onResponse: (callback) => {
      core.response = callback;
    },
    send: (request) => {
      sent.push(request);
      return refuse
        ? Promise.reject(new Error("handler_failed: ChatNotListening"))
        : Promise.resolve();
    },
  };
  let count = 0;
  const outside: string[] = [];
  const relayFetch = createChatRelayFetch(
    bridge,
    (input) => {
      outside.push(String(input));
      return Promise.resolve(new Response("outside"));
    },
    () => {
      count += 1;
      return `r-${count}`;
    }
  );
  return { bridge, core, outside, relayFetch };
}

const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const url = `${chatRelayOrigin}/eve/v1/session/wrun_1/stream?startIndex=2`;

test("a Chat request goes to Sage and nowhere else", async () => {
  const { core, outside, relayFetch } = fakeCore();
  const reply = relayFetch(`${chatRelayOrigin}/eve/v1/session`, {
    body: '{"message":"made-up text"}',
    headers: new Headers({ "Content-Type": "application/json" }),
    method: "POST",
  });
  assert.deepEqual(core.sent, [
    {
      body: '{"message":"made-up text"}',
      headers: { "content-type": "application/json" },
      id: "r-1",
      method: "POST",
      path: "/eve/v1/session",
    },
  ]);
  core.response({
    headers: [["x-eve-session-id", "wrun_1"]],
    id: "r-1",
    status: 202,
  });
  core.data({ data: base64(Buffer.from('{"ok":true}')), id: "r-1" });
  core.end({ id: "r-1", ok: true });
  const response = await reply;
  assert.equal(response.status, 202);
  assert.equal(response.headers.get("x-eve-session-id"), "wrun_1");
  assert.deepEqual(await response.json(), { ok: true });
  assert.deepEqual(outside, []);
});

test("a Request object is refused, not sent without its body", async () => {
  const { core, outside, relayFetch } = fakeCore();
  await assert.rejects(
    relayFetch(new Request(url, { body: "made-up text", method: "POST" })),
    TypeError
  );
  assert.deepEqual([core.sent, outside], [[], []]);
});

test("any other request keeps the page's own fetch", async () => {
  const { core, outside, relayFetch } = fakeCore();
  await relayFetch("/assets/a.json");
  await relayFetch(`${chatRelayOrigin}.example/eve/v1/session`);
  assert.deepEqual(outside, [
    "/assets/a.json",
    `${chatRelayOrigin}.example/eve/v1/session`,
  ]);
  assert.deepEqual(core.sent, []);
});

test("a reply streams as it comes, though a part ends inside a character", async () => {
  const { core, relayFetch } = fakeCore();
  const reply = relayFetch(url);
  core.response({ headers: [], id: "r-1", status: 200 });
  const { body } = await reply;
  assert.ok(body);
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  const bytes = Buffer.from("hi 🌿");
  core.data({ data: base64(bytes.subarray(0, 5)), id: "r-1" });
  assert.equal((await reader.read()).value, "hi ");
  core.data({ data: base64(bytes.subarray(5)), id: "r-1" });
  core.data({ data: base64(Buffer.from("other")), id: "r-9" });
  core.end({ id: "r-1", ok: true });
  assert.equal((await reader.read()).value, "🌿");
  assert.equal((await reader.read()).done, true);
});

test("a refused or lost request fails the way eve's client retries on", async () => {
  const refused = fakeCore({ refuse: true });
  await assert.rejects(refused.relayFetch(url), new TypeError("Load failed"));

  const early = fakeCore();
  const noAnswer = early.relayFetch(url);
  early.core.end({ id: "r-1", ok: false });
  await assert.rejects(noAnswer, new TypeError("Load failed"));

  const late = fakeCore();
  const reply = late.relayFetch(url);
  late.core.response({ headers: [], id: "r-1", status: 200 });
  const response = await reply;
  late.core.end({ id: "r-1", ok: false });
  await assert.rejects(response.text(), new TypeError("Load failed"));
});

test("aborting stops the request in Sage, before and after the answer starts", async () => {
  const { core, relayFetch } = fakeCore();
  const before = new AbortController();
  const waiting = relayFetch(url, { signal: before.signal });
  before.abort();
  await assert.rejects(waiting, { name: "AbortError" });

  const after = new AbortController();
  const reply = relayFetch(url, { signal: after.signal });
  core.response({ headers: [], id: "r-2", status: 200 });
  const response = await reply;
  after.abort();
  await assert.rejects(response.text(), { name: "AbortError" });
  assert.deepEqual(core.cancelled, ["r-1", "r-2"]);

  await assert.rejects(relayFetch(url, { signal: after.signal }), {
    name: "AbortError",
  });
  assert.equal(core.sent.length, 2, "an aborted request is never sent");
});

test("closing the reply stops the request in Sage, once", async () => {
  const { core, relayFetch } = fakeCore();
  const reply = relayFetch(url);
  core.response({ headers: [], id: "r-1", status: 200 });
  await (await reply).body?.cancel();
  core.data({ data: base64(Buffer.from("late")), id: "r-1" });
  core.end({ id: "r-1", ok: false });
  assert.deepEqual(core.cancelled, ["r-1"]);
});

test("a finished request ignores a later abort, and 204 has no body", async () => {
  const { core, relayFetch } = fakeCore();
  const controller = new AbortController();
  const reply = relayFetch(url, { signal: controller.signal });
  core.response({ headers: [], id: "r-1", status: 204 });
  core.end({ id: "r-1", ok: true });
  assert.equal((await reply).body, null);
  controller.abort();
  assert.deepEqual(core.cancelled, []);
});

test("a request too large for one bridge call fails at once, and is not sent", async () => {
  const { core, relayFetch } = fakeCore();
  // Escaped twice, a quote takes four bytes and a line break three.
  for (const text of [
    "a".repeat(1024 * 1024),
    '"'.repeat(262_144),
    "\n".repeat(349_526),
    "🌿".repeat(262_144),
  ]) {
    const body = JSON.stringify({ message: text });
    // biome-ignore lint/performance/noAwaitInLoops: each case stands alone.
    await assert.rejects(
      relayFetch(`${chatRelayOrigin}/eve/v1/session`, { body, method: "POST" }),
      ChatMessageTooLongError
    );
    assert.equal(chatMessageTooLong(text), true);
  }
  assert.deepEqual(core.sent, []);
});

test("a message that Chat accepts always fits, with a restored chat's history", () => {
  const { core, relayFetch } = fakeCore();
  const clientContext = '"'.repeat(12 * 1024);
  for (const unit of ["a", '"', "\n", "🌿"]) {
    let low = 0;
    let high = 1024 * 1024;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (chatMessageTooLong(unit.repeat(middle))) {
        high = middle - 1;
      } else {
        low = middle;
      }
    }
    const body = JSON.stringify({ clientContext, message: unit.repeat(low) });
    relayFetch(`${chatRelayOrigin}/eve/v1/session`, {
      body,
      method: "POST",
    }).catch(() => undefined);
    assert.equal(core.sent.at(-1)?.body, body, JSON.stringify(unit));
  }
});

test("a new page stops what the page before it left open", () => {
  const { bridge, core } = fakeCore();
  const pageFetch = globalThis.fetch;
  try {
    installChatRelay(bridge);
    assert.equal(core.allCancelled, 1);
    assert.notEqual(globalThis.fetch, pageFetch);
  } finally {
    globalThis.fetch = pageFetch;
  }
});
