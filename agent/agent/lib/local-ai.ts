// Packaged Chat's connections to Sage's Ollama.
//
// Another program can listen on Ollama's port when Sage's own server does not,
// and Chat must send it nothing. So Chat asks Sage which process is Sage's
// Ollama before and after each connect. When it is the same one both times,
// nothing else could have taken the connection in between.

import http from "node:http";
import net from "node:net";
import { Readable } from "node:stream";

/** The process id of Sage's Ollama while it holds the port, or null. */
export type ReadServerPid = () => Promise<number | null>;

const notRunningMessage = "Local AI is not running.";
// As long as the built-in fetch waits for headers, and between two chunks.
const IDLE_TIMEOUT_MS = 300_000;

function connect(host: string, port: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    socket.once("error", reject);
    socket.once("connect", () => {
      socket.off("error", reject);
      resolve(socket);
    });
  });
}

async function connectToSageOllama(
  url: URL,
  readServerPid: ReadServerPid
): Promise<net.Socket> {
  const before = await readServerPid();
  if (before === null) {
    throw new Error(notRunningMessage);
  }
  const socket = await connect(url.hostname, Number(url.port));
  // The socket has no owner yet, so an error now must not end the process.
  const ignore = () => undefined;
  socket.on("error", ignore);
  try {
    const after = await readServerPid();
    // A connection that closed during the check reports nothing more, so a
    // request on it would never end.
    if (after !== before || socket.destroyed) {
      throw new Error(notRunningMessage);
    }
  } catch (error) {
    socket.destroy();
    throw error;
  }
  socket.off("error", ignore);
  return socket;
}

function responseFrom(res: http.IncomingMessage): Response {
  const headers = new Headers();
  for (const [name, values] of Object.entries(res.headersDistinct)) {
    for (const value of values ?? []) {
      headers.append(name, value);
    }
  }
  return new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, {
    headers,
    status: res.statusCode ?? 0,
  });
}

/**
 * A `fetch` that sends nothing until Sage confirms who took the connection.
 * Each request opens its own connection. A refused one fails like any other
 * network error.
 */
export function createLocalAiFetch(
  readServerPid: ReadServerPid,
  idleTimeoutMs = IDLE_TIMEOUT_MS
): typeof fetch {
  return (input, init) =>
    new Promise((resolve, reject) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const body = init?.body ?? undefined;
      if (body !== undefined && typeof body !== "string") {
        throw new TypeError("Local AI requests must have a text body.");
      }
      const req = http.request(
        url,
        {
          createConnection: (_options, done) => {
            connectToSageOllama(url, readServerPid).then(
              (socket) => done(null, socket),
              (error: Error) => done(error, new net.Socket())
            );
            return null;
          },
          headers: Object.fromEntries(new Headers(init?.headers)),
          method: init?.method ?? "GET",
          signal: init?.signal ?? undefined,
        },
        (res) => resolve(responseFrom(res))
      );
      // The `timeout` option does nothing here: it needs a socket that Node
      // opened itself.
      req.setTimeout(idleTimeoutMs, () => {
        req.destroy(new Error("Local AI did not answer in time."));
      });
      req.on("error", (error) => {
        reject(
          error.name === "AbortError"
            ? error
            : new TypeError("fetch failed", { cause: error })
        );
      });
      req.end(body);
    });
}
