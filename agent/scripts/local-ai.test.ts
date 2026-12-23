import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";
import { setTimeout } from "node:timers/promises";

import { createLocalAiFetch } from "../agent/lib/local-ai.ts";

const prompt = JSON.stringify({ prompt: "private text" });

/**
 * Starts `server` on a free port and returns its address. The end of the test
 * closes its connections too, so a call that never ends cannot hold up the run.
 */
async function open(t: TestContext, server: net.Server): Promise<string> {
  const sockets = new Set<net.Socket>();
  server.on("connection", (socket) => sockets.add(socket));
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => {
    server.close();
    for (const socket of sockets) {
      socket.destroy();
    }
  });
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}/api`;
}

/** A program on the port. It notes each connection and every byte it gets. */
async function listen(t: TestContext) {
  const seen = { bytes: 0, connections: 0 };
  const server = net.createServer((socket) => {
    seen.connections += 1;
    socket.on("data", (chunk) => {
      seen.bytes += chunk.length;
    });
    socket.on("error", () => undefined);
  });
  return { seen, url: `${await open(t, server)}/chat` };
}

function pids(...answers: (number | null)[]) {
  return () => Promise.resolve(answers.shift() ?? null);
}

function refused(error: unknown): boolean {
  assert.ok(error instanceof TypeError);
  assert.equal(error.message, "fetch failed");
  assert.equal((error.cause as Error).message, "Local AI is not running.");
  return true;
}

test("it does not connect while Sage's Ollama does not hold the port", async (t) => {
  const { seen, url } = await listen(t);
  const localAiFetch = createLocalAiFetch(pids(null));
  await assert.rejects(
    localAiFetch(url, { body: prompt, method: "POST" }),
    refused
  );
  assert.deepEqual(seen, { bytes: 0, connections: 0 });
});

test("it sends nothing when Sage's Ollama changes or goes away during the connect", async (t) => {
  for (const after of [null, 42]) {
    // biome-ignore lint/performance/noAwaitInLoops: each case has its own server.
    const { seen, url } = await listen(t);
    const localAiFetch = createLocalAiFetch(pids(41, after));
    await assert.rejects(
      localAiFetch(url, { body: prompt, method: "POST" }),
      refused
    );
    assert.equal(seen.bytes, 0);
  }
});

test("it sends nothing when Sage cannot be asked", async (t) => {
  const { seen, url } = await listen(t);
  const localAiFetch = createLocalAiFetch(() =>
    Promise.reject(new Error("Sage is not running."))
  );
  await assert.rejects(localAiFetch(url, { body: prompt, method: "POST" }));
  assert.equal(seen.bytes, 0);
});

test("a connection that closes during the second check fails the call", {
  timeout: 5000,
}, async (t) => {
  const server = net.createServer();
  const accepted = once(server, "connection");
  const base = await open(t, server);
  let asked = 0;
  const localAiFetch = createLocalAiFetch(async () => {
    asked += 1;
    if (asked === 2) {
      const [socket] = (await accepted) as [net.Socket];
      socket.resetAndDestroy();
      await setTimeout(50);
    }
    return 41;
  });
  await assert.rejects(
    localAiFetch(`${base}/chat`, { body: prompt, method: "POST" }),
    refused
  );
  assert.equal(asked, 2);
});

test("a call ends when Ollama goes quiet, before or during its answer", {
  timeout: 5000,
}, async (t) => {
  const { url } = await listen(t);
  const localAiFetch = createLocalAiFetch(() => Promise.resolve(41), 100);
  await assert.rejects(
    localAiFetch(url, { body: prompt, method: "POST" }),
    (error: TypeError) =>
      (error.cause as Error).message === "Local AI did not answer in time."
  );

  const base = await open(
    t,
    http.createServer((_req, res) => {
      res.write("one\n");
    })
  );
  const reply = await localAiFetch(`${base}/chat`);
  await assert.rejects(reply.text());
});

test("it streams the reply from Sage's Ollama and checks every request", async (t) => {
  const bodies: string[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      bodies.push(`${req.method} ${req.url} ${Buffer.concat(chunks)}`);
      res.writeHead(201, { "content-type": "application/x-ndjson" });
      res.write("one\n");
      setTimeout(20).then(() => res.end("two\n"));
    });
  });
  const base = await open(t, server);
  let asked = 0;
  const localAiFetch = createLocalAiFetch(() => {
    asked += 1;
    return Promise.resolve(41);
  });

  const reply = await localAiFetch(`${base}/chat`, {
    body: prompt,
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  assert.equal(reply.status, 201);
  assert.equal(reply.headers.get("content-type"), "application/x-ndjson");
  assert.equal(await reply.text(), "one\ntwo\n");
  await (await localAiFetch(`${base}/tags`)).text();
  assert.deepEqual(bodies, [`POST /api/chat ${prompt}`, "GET /api/tags "]);
  assert.equal(asked, 4);
});

test("an abort ends a call that is waiting for its answer", async (t) => {
  const { url } = await listen(t);
  const localAiFetch = createLocalAiFetch(() => Promise.resolve(41));
  await assert.rejects(
    localAiFetch(url, {
      body: prompt,
      method: "POST",
      signal: AbortSignal.timeout(50),
    }),
    { name: "AbortError" }
  );
});
