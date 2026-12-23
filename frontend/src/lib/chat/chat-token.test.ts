import assert from "node:assert/strict";
import test from "node:test";

import {
  ChatNotListeningError,
  chatTokenForRequest,
  chatTokenPollMs,
  chatTokenWaitMs,
} from "./chat-token.ts";

function fakeClock() {
  let time = 0;
  return {
    now: () => time,
    sleep: (ms: number) => {
      time += ms;
      return Promise.resolve();
    },
  };
}

test("each request reads the token again", async () => {
  let reads = 0;
  const read = () => {
    reads += 1;
    return Promise.resolve(`token-${reads}`);
  };
  assert.equal(await chatTokenForRequest({ read }), "token-1");
  assert.equal(await chatTokenForRequest({ read }), "token-2");
});

test("a request waits while Sage's Chat server is not listening", async () => {
  const clock = fakeClock();
  const answers = [null, null, "token"];
  const token = await chatTokenForRequest({
    ...clock,
    read: () => Promise.resolve(answers.shift() ?? null),
  });
  assert.equal(token, "token");
  assert.equal(clock.now(), 2 * chatTokenPollMs);
});

test("a request gives up without a token when the server never listens", async () => {
  const clock = fakeClock();
  await assert.rejects(
    chatTokenForRequest({ ...clock, read: () => Promise.resolve(null) }),
    ChatNotListeningError
  );
  assert.equal(clock.now(), chatTokenWaitMs);
});

test("a message does not wait for the server", async () => {
  const clock = fakeClock();
  let reads = 0;
  await assert.rejects(
    chatTokenForRequest({
      ...clock,
      read: () => {
        reads += 1;
        return Promise.resolve(null);
      },
      waitMs: 0,
    }),
    ChatNotListeningError
  );
  assert.equal(reads, 1);
  assert.equal(clock.now(), 0);
  assert.equal(
    await chatTokenForRequest({
      ...clock,
      read: () => Promise.resolve("token"),
      waitMs: 0,
    }),
    "token"
  );
});

test("a locked Sage ends the request at once", async () => {
  const clock = fakeClock();
  await assert.rejects(
    chatTokenForRequest({
      ...clock,
      read: () => Promise.reject(new Error("Locked")),
    }),
    { message: "Locked" }
  );
  assert.equal(clock.now(), 0);
});
