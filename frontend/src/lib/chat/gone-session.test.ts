import assert from "node:assert/strict";
import test from "node:test";

import { SessionStore } from "eve/client";

import { createGoneSessionFetch } from "./gone-session.ts";
import { isEndedSessionError } from "./session-recovery.ts";

const base = "http://chat.sage.invalid";
const stream = `${base}/eve/v1/session/wrun_1/stream?startIndex=4`;

function answering(status: number, body: string) {
  const calls: string[] = [];
  const inner: typeof fetch = (input) => {
    calls.push(String(input));
    return Promise.resolve(
      new Response(body, {
        headers: { "content-type": "application/json", "x-kept": "yes" },
        status,
      })
    );
  };
  return { calls, chatFetch: createGoneSessionFetch(inner) };
}

const gone = JSON.stringify({ error: "Session not found.", ok: false });

test("a missing session's stream reads as expired", async () => {
  const response = await answering(404, gone).chatFetch(stream);
  assert.equal(response.status, 410);
  assert.equal(response.headers.get("x-kept"), "yes");
  assert.deepEqual(await response.json(), {
    code: "session_expired",
    error: "Session not found.",
    ok: false,
  });
});

test("every other answer comes back as it was", async () => {
  const cases: [string, number, string][] = [
    [stream, 200, "{}"],
    [stream, 404, "Cannot find any route"],
    [stream, 404, JSON.stringify({ error: "Not found." })],
    [stream, 503, gone],
    [`${base}/eve/v1/session/wrun_1`, 404, gone],
    [`${base}/eve/v1/health`, 404, gone],
  ];
  for (const [url, status, body] of cases) {
    // biome-ignore lint/performance/noAwaitInLoops: each case reads its own answer.
    const response = await answering(status, body).chatFetch(url);
    assert.equal(response.status, status, `${status} ${url}`);
    assert.equal(await response.text(), body);
  }
});

test("a chat whose session is gone learns it from one request", async () => {
  const { calls, chatFetch } = answering(404, gone);
  const errors: unknown[] = [];
  const store = new SessionStore({
    baseUrl: base,
    fetch: chatFetch,
    initialSession: { sessionId: "wrun_1", streamIndex: 4 },
  });
  store.setCallbacks({ onError: (error) => errors.push(error) });
  await store.resume().catch(() => undefined);
  assert.equal(calls.length, 1);
  assert.equal(store.snapshot.status, "idle");
  assert.ok(errors.length > 0);
  assert.ok(errors.every(isEndedSessionError));
});
