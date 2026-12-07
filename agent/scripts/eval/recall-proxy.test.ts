import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import {
  MAX_SOCKET_PATH_BYTES,
  PROXY_DISCOVERY_NAME,
  proxySocketPath,
  type RecallLogLine,
  startRecallProxy,
} from "./recall-proxy.ts";

const TOKEN = "sage-token-0123456789";
const tooLongPattern = /longer than 103 bytes/u;
const namesNoSocketPattern = /names no socket/u;

const RECALL_ANSWER = {
  about: "",
  keywordOnly: false,
  sources: [
    {
      date: "2026-10-03",
      id: "entry-12",
      text: "The rent went up again.",
      title: "Rent",
    },
  ],
  topics: [{ id: 7, kind: "person", name: "Mia", pageText: "Mia called." }],
};

function bigBody(): Buffer {
  const body = Buffer.alloc(3 * 1024 * 1024 + 17);
  for (let index = 0; index < body.length; index += 1) {
    body[index] = (index * 31 + 7) % 256;
  }
  return body;
}

interface SeenRequest {
  authorization: string | undefined;
  body: Buffer;
  method: string | undefined;
  url: string | undefined;
}

interface FakeSage {
  seen: SeenRequest[];
  socket: string;
}

function tempDir(t: TestContext): string {
  // Short on purpose: macOS caps a socket path at 104 bytes.
  const dir = mkdtempSync(join(tmpdir(), "rp-"));
  t.after(() => {
    rmSync(dir, { force: true, recursive: true });
  });
  return dir;
}

/** A Sage that checks the token and answers a few routes. */
async function fakeSage(t: TestContext, dir: string): Promise<FakeSage> {
  const socket = join(dir, "sage.sock");
  const seen: SeenRequest[] = [];
  const big = bigBody();
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      seen.push({
        authorization: req.headers.authorization,
        body,
        method: req.method,
        url: req.url,
      });
      if (req.headers.authorization !== `Bearer ${TOKEN}`) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end('{"error":"unauthorized"}');
        return;
      }
      if (req.url === "/health") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end('{"ok":true}');
      } else if (req.url === "/echo") {
        res.writeHead(201, {
          "content-type": "application/octet-stream",
          "x-sage": "echo",
        });
        res.end(body);
      } else if (req.url === "/big") {
        // No length, so it streams in chunks.
        res.writeHead(200, { "content-type": "application/octet-stream" });
        for (let start = 0; start < big.length; start += 65_536) {
          res.write(big.subarray(start, start + 65_536));
        }
        res.end();
      } else if (req.url === "/memory/recall") {
        if (req.headers["x-locked"] === "1") {
          res.writeHead(409, { "content-type": "application/json" });
          res.end('{"error":"locked"}');
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(RECALL_ANSWER));
      } else {
        res.writeHead(404, { "content-type": "application/json" });
        res.end('{"error":"not found"}');
      }
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(socket, resolve);
  });
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      })
  );
  return { seen, socket };
}

function writeDiscovery(dir: string, socket: string): string {
  const file = join(dir, "agent-server.json");
  writeFileSync(
    file,
    JSON.stringify({ pid: 4242, socket, token: TOKEN, version: 1 })
  );
  return file;
}

interface Answer {
  body: Buffer;
  headers: http.IncomingHttpHeaders;
  status: number;
}

interface Request {
  body?: Buffer | string;
  headers?: Record<string, string>;
  method?: string;
  path: string;
}

function send(socket: string, request: Request): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        headers: { authorization: `Bearer ${TOKEN}`, ...request.headers },
        method: request.method ?? "GET",
        path: request.path,
        socketPath: socket,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => {
          chunks.push(chunk);
        });
        res.on("end", () => {
          resolve({
            body: Buffer.concat(chunks),
            headers: res.headers,
            status: res.statusCode ?? 0,
          });
        });
        res.on("error", reject);
      }
    );
    req.on("error", reject);
    if (request.body !== undefined) {
      req.write(request.body);
    }
    req.end();
  });
}

function readLog(file: string): RecallLogLine[] {
  if (!existsSync(file)) {
    return [];
  }
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as RecallLogLine);
}

const recallBody = JSON.stringify({
  known: ["entry-3"],
  latest: "How has the rent been going lately?",
  texts: ["How has the rent been going lately?"],
  wantAbout: true,
});

test("every request and answer passes through unchanged, and only recalls are written down", async (t) => {
  const dir = tempDir(t);
  const sage = await fakeSage(t, dir);
  const logFile = join(dir, "recall.jsonl");
  const proxy = await startRecallProxy({
    discoveryFile: writeDiscovery(dir, sage.socket),
    logFile,
    socketDir: dir,
  });
  t.after(() => proxy.stop());

  const large = bigBody();
  const requests: Request[] = [
    { path: "/health" },
    { body: large, method: "POST", path: "/echo" },
    { path: "/big" },
    { body: "{}", method: "POST", path: "/journal/search" },
    { body: recallBody, method: "POST", path: "/memory/recall" },
    {
      body: recallBody,
      headers: { "x-locked": "1" },
      method: "POST",
      path: "/memory/recall",
    },
    { headers: { authorization: "Bearer wrong" }, path: "/health" },
  ];
  for (const request of requests) {
    // biome-ignore lint/performance/noAwaitInLoops: each pair is compared in turn
    const direct = await send(sage.socket, request);
    const proxied = await send(proxy.socket, request);
    assert.equal(proxied.status, direct.status, request.path);
    assert.ok(proxied.body.equals(direct.body), `${request.path} body`);
    assert.equal(
      proxied.headers["content-type"],
      direct.headers["content-type"],
      request.path
    );
    assert.equal(proxied.headers["x-sage"], direct.headers["x-sage"]);
  }
  const echoed = await send(proxy.socket, {
    body: large,
    method: "POST",
    path: "/echo",
  });
  assert.ok(echoed.body.equals(large), "a large body comes back byte for byte");
  const streamed = await send(proxy.socket, { path: "/big" });
  assert.ok(streamed.body.equals(large), "a streamed answer arrives whole");

  // Sage saw what the agent sent: the token, and the body unchanged.
  const throughProxy = sage.seen.filter((_, index) => index % 2 === 1);
  assert.equal(throughProxy[1]?.authorization, `Bearer ${TOKEN}`);
  assert.ok(throughProxy[1]?.body.equals(large));
  assert.equal(throughProxy[4]?.body.toString("utf8"), recallBody);

  const lines = readLog(logFile);
  assert.equal(lines.length, 2, "only the two recalls are written down");
  assert.deepEqual(lines[0]?.request, JSON.parse(recallBody));
  assert.equal(lines[0]?.status, 200);
  assert.deepEqual(lines[0]?.response, RECALL_ANSWER);
  assert.equal(lines[1]?.status, 409);
  assert.deepEqual(lines[1]?.response, { error: "locked" });
  assert.ok(!readFileSync(logFile, "utf8").includes(TOKEN), "no token");
});

test("the copy of agent-server.json keeps every field and the token, and names the proxy's socket", async (t) => {
  const dir = tempDir(t);
  const sage = await fakeSage(t, dir);
  const discoveryFile = writeDiscovery(dir, sage.socket);
  const before = readFileSync(discoveryFile, "utf8");
  const proxy = await startRecallProxy({
    discoveryFile,
    logFile: join(dir, "recall.jsonl"),
    socketDir: dir,
  });
  t.after(() => proxy.stop());
  assert.equal(proxy.discoveryFile, join(dir, PROXY_DISCOVERY_NAME));
  const copy = JSON.parse(readFileSync(proxy.discoveryFile, "utf8"));
  assert.deepEqual(copy, {
    pid: 4242,
    socket: proxy.socket,
    token: TOKEN,
    version: 1,
  });
  assert.notEqual(proxy.socket, sage.socket);
  assert.equal(readFileSync(discoveryFile, "utf8"), before, "the original");
  const health = await send(proxy.socket, { path: "/health" });
  assert.equal(health.body.toString("utf8"), '{"ok":true}');
});

test("stop closes the proxy and deletes its socket and the copy, and a second stop is harmless", async (t) => {
  const dir = tempDir(t);
  const sage = await fakeSage(t, dir);
  const proxy = await startRecallProxy({
    discoveryFile: writeDiscovery(dir, sage.socket),
    logFile: join(dir, "recall.jsonl"),
    socketDir: dir,
  });
  // An idle connection the agent kept open does not hold the stop.
  await send(proxy.socket, { path: "/health" });
  assert.ok(existsSync(proxy.socket));
  await proxy.stop();
  await proxy.stop();
  assert.equal(existsSync(proxy.socket), false);
  assert.equal(existsSync(proxy.discoveryFile), false);
  await assert.rejects(send(proxy.socket, { path: "/health" }));
});

test("a recall Sage cannot answer comes back 502 and is written down as one", async (t) => {
  const dir = tempDir(t);
  const logFile = join(dir, "recall.jsonl");
  const proxy = await startRecallProxy({
    discoveryFile: writeDiscovery(dir, join(dir, "gone.sock")),
    logFile,
    socketDir: dir,
  });
  t.after(() => proxy.stop());
  const answer = await send(proxy.socket, {
    body: recallBody,
    method: "POST",
    path: "/memory/recall",
  });
  assert.equal(answer.status, 502);
  const [line] = readLog(logFile);
  assert.equal(line?.status, 502);
  assert.deepEqual(line?.request, JSON.parse(recallBody));
  assert.equal(line?.response, "");
});

test("the proxy refuses a discovery file with no socket, and a socket path macOS cannot hold", async (t) => {
  const dir = tempDir(t);
  const file = join(dir, "agent-server.json");
  writeFileSync(file, JSON.stringify({ token: TOKEN }));
  await assert.rejects(
    startRecallProxy({ discoveryFile: file, logFile: join(dir, "x.jsonl") }),
    namesNoSocketPattern
  );
  assert.ok(Buffer.byteLength(proxySocketPath()) <= MAX_SOCKET_PATH_BYTES);
  assert.throws(() => proxySocketPath(`/${"d".repeat(120)}`), tooLongPattern);
});
