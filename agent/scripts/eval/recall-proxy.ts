// Records what Sage's memory adds before each Chat reply.
//
// Before each turn, Chat's recall asks Sage (`POST /memory/recall`) for the
// pages and sources close to the message, and eve adds them to the model's
// context. eve does not put them in the session stream an eval reads, and
// nothing under agent/agent/ may refer to eval code. So the runner puts this
// proxy between the eval Chat server and the throwaway Sage, for memory-on
// setups only.
//
// The proxy listens on a socket of its own and writes a copy of Sage's
// agent-server.json that names that socket, with the same token. The Chat
// server reads the copy (`SAGE_DISCOVERY_FILE`). Every request and answer
// passes through unchanged, and Sage still checks the token. Only a recall is
// written down: its body, the status, and the answer, as one JSON line, which
// `sendTurn` in `agent/evals/lib/turn.ts` reads after each turn
// (`SAGE_EVAL_RECALL_LOG`). Headers, and so the token, are never written.

import {
  appendFileSync,
  chmodSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** The route whose requests and answers the proxy writes down. */
export const RECALL_ROUTE = "/memory/recall";

/** macOS caps a socket path at 104 bytes, counting the zero at its end. */
export const MAX_SOCKET_PATH_BYTES = 103;

/** The file name of the copy of agent-server.json, beside the original. */
export const PROXY_DISCOVERY_NAME = "agent-server.recall.json";

/**
 * Headers that belong to one connection, not to the message. Node sets them
 * again for each side, so the body still arrives byte for byte.
 */
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

export interface RecallProxyOptions {
  /** The throwaway Sage's agent-server.json. */
  discoveryFile: string;
  /** Where each recall is appended, one JSON line each. */
  logFile: string;
  /** The folder the socket goes in. Defaults to the temp folder. */
  socketDir?: string;
}

export interface RecallProxy {
  /** The copy of agent-server.json for the Chat server, which names the proxy. */
  discoveryFile: string;
  logFile: string;
  /** The proxy's socket. */
  socket: string;
  /** Closes the proxy and deletes its socket and the copy. Safe to call twice. */
  stop: () => Promise<void>;
}

/** One line of the log: one recall, as the agent sent it and Sage answered it. */
export interface RecallLogLine {
  /** When the answer ended. */
  at: string;
  /** The body the agent sent, parsed when it is JSON. */
  request: unknown;
  /** Sage's answer, parsed when it is JSON. Empty when Sage could not be reached. */
  response: unknown;
  /** The status the agent saw. 502 when Sage could not be reached. */
  status: number;
}

interface Discovery {
  fields: Record<string, unknown>;
  socket: string;
}

let socketsMade = 0;

/** A short socket path that no other proxy of this process uses. */
export function proxySocketPath(dir: string = tmpdir()): string {
  socketsMade += 1;
  const path = join(dir, `sr-${process.pid}-${socketsMade}.sock`);
  if (Buffer.byteLength(path) > MAX_SOCKET_PATH_BYTES) {
    throw new Error(
      `The recall proxy's socket path is longer than ${MAX_SOCKET_PATH_BYTES} bytes: ${path}`
    );
  }
  return path;
}

function readDiscovery(file: string): Discovery {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`Could not read Sage's agent-server.json at ${file}.`, {
      cause: error,
    });
  }
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    !("socket" in parsed) ||
    typeof parsed.socket !== "string" ||
    parsed.socket.length === 0 ||
    !("token" in parsed) ||
    typeof parsed.token !== "string" ||
    parsed.token.length === 0
  ) {
    throw new Error(`Sage's agent-server.json at ${file} names no socket.`);
  }
  return {
    fields: parsed as Record<string, unknown>,
    socket: parsed.socket,
  };
}

/** Raw header pairs without the ones that belong to one connection. */
function messageHeaders(raw: readonly string[]): string[] {
  const kept: string[] = [];
  for (let index = 0; index + 1 < raw.length; index += 2) {
    const name = raw[index] ?? "";
    if (!HOP_BY_HOP.has(name.toLowerCase())) {
      kept.push(name, raw[index + 1] ?? "");
    }
  }
  return kept;
}

function isRecall(req: http.IncomingMessage): boolean {
  if (req.method !== "POST" || req.url === undefined) {
    return false;
  }
  const query = req.url.indexOf("?");
  return (query === -1 ? req.url : req.url.slice(0, query)) === RECALL_ROUTE;
}

function parsedOrText(body: Buffer): unknown {
  const text = body.toString("utf8");
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function writeRecall(
  logFile: string,
  request: readonly Buffer[],
  status: number,
  response: readonly Buffer[]
): void {
  const line: RecallLogLine = {
    at: new Date().toISOString(),
    request: parsedOrText(Buffer.concat(request)),
    response: parsedOrText(Buffer.concat(response)),
    status,
  };
  try {
    // One write for the whole line, so a reader never sees half of it.
    appendFileSync(logFile, `${JSON.stringify(line)}\n`, { mode: 0o600 });
  } catch {
    // A line that could not be written makes that turn's recall look failed.
    // The proxy keeps passing requests through.
  }
}

/** Sends one request on to Sage and its answer back, unchanged. */
function forward(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  upstreamSocket: string,
  logFile: string
): void {
  const recall = isRecall(req);
  const requestBody: Buffer[] = [];
  const responseBody: Buffer[] = [];
  let logged = false;
  const log = (status: number): void => {
    if (recall && !logged) {
      logged = true;
      writeRecall(logFile, requestBody, status, responseBody);
    }
  };
  const upstream = http.request(
    {
      agent: false,
      headers: messageHeaders(req.rawHeaders),
      method: req.method,
      path: req.url,
      socketPath: upstreamSocket,
    },
    (answer) => {
      const status = answer.statusCode ?? 502;
      res.writeHead(
        status,
        answer.statusMessage,
        messageHeaders(answer.rawHeaders)
      );
      if (recall) {
        answer.on("data", (chunk: Buffer) => {
          responseBody.push(chunk);
        });
      }
      answer.pipe(res, { end: false });
      answer.on("end", () => {
        // The line is written before the agent sees the end of the answer, so
        // it is there by the time the turn ends.
        log(status);
        res.end();
      });
      answer.on("close", () => {
        if (!answer.complete) {
          // Sage's answer was cut off, so the agent gets a broken one.
          log(502);
          res.destroy();
        }
      });
    }
  );
  upstream.on("error", () => {
    log(502);
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.writeHead(502, { "content-type": "application/json" });
    res.end('{"error":"recall proxy could not reach Sage"}');
  });
  if (recall) {
    req.on("data", (chunk: Buffer) => {
      requestBody.push(chunk);
    });
  }
  req.pipe(upstream);
  res.on("close", () => {
    if (!res.writableFinished) {
      upstream.destroy();
    }
  });
}

/**
 * Starts the proxy in front of the Sage that `discoveryFile` names, and writes
 * the copy of that file for the Chat server. The copy keeps every field, the
 * token included, and names the proxy's socket.
 */
export async function startRecallProxy(
  options: RecallProxyOptions
): Promise<RecallProxy> {
  const discovery = readDiscovery(options.discoveryFile);
  const socket = proxySocketPath(options.socketDir);
  const copy = join(dirname(options.discoveryFile), PROXY_DISCOVERY_NAME);
  rmSync(socket, { force: true });
  const server = http.createServer((req, res) => {
    forward(req, res, discovery.socket, options.logFile);
  });
  // Sage and the agent keep their own time limits. The proxy adds none.
  server.requestTimeout = 0;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socket, () => {
      server.off("error", reject);
      resolve();
    });
  });
  let stopped: Promise<void> | undefined;
  const stop = (): Promise<void> => {
    stopped ??= new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
      // The agent keeps idle connections open. They would hold the close.
      server.closeAllConnections();
    }).then(() => {
      rmSync(socket, { force: true });
      rmSync(copy, { force: true });
    });
    return stopped;
  };
  try {
    chmodSync(socket, 0o600);
    writeFileSync(
      copy,
      `${JSON.stringify({ ...discovery.fields, socket })}\n`,
      { mode: 0o600 }
    );
  } catch (error) {
    await stop();
    throw error;
  }
  return { discoveryFile: copy, logFile: options.logFile, socket, stop };
}
