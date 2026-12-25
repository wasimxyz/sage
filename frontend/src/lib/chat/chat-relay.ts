/**
 * How the Chat screen reaches packaged Chat.
 *
 * The page never calls Chat's port. WebKit sends a waiting request again when
 * its connection dies, to whatever listens on the port by then, and the request
 * carries the message. So the page hands each request to Sage, which connects
 * to its own Chat server, adds the token, and sends the request once. The
 * answer comes back as window events. `src/chat_relay.zig` is the other side.
 *
 * eve's client, through `gone-session.ts`, and the health check call the global
 * `fetch`, so `installChatRelay` wraps it for one made-up address. Nothing answers at that
 * address and the page's `connect-src` leaves it out, so a call that misses the
 * wrapper fails instead of going out.
 */

/** A name that can never resolve: `.invalid` is reserved for that. */
export const chatRelayOrigin = "http://chat.sage.invalid";

/** The most one bridge call can hold, `max_message_bytes` in the Native SDK. */
const bridgeCallBytes = 1024 * 1024;
/** What the SDK puts around the request: the call's own id and command. */
const bridgeWrapperBytes = 256;
/**
 * Kept free next to the text of a message, for the rest of its request. The
 * largest part is the history of a restored chat, which is up to 12 KB before
 * it is escaped.
 */
const messageReserveBytes = 64 * 1024;
const encoder = new TextEncoder();

function jsonBytes(value: unknown): number {
  return encoder.encode(JSON.stringify(value)).byteLength;
}

/**
 * True when a message cannot go to Sage in one bridge call. The text is JSON
 * inside JSON there, so quotes and line breaks take more room than letters.
 */
export function chatMessageTooLong(text: string): boolean {
  return (
    jsonBytes(JSON.stringify(text)) > bridgeCallBytes - messageReserveBytes
  );
}

/** Nothing was sent, because the request does not fit in one bridge call. */
export class ChatMessageTooLongError extends Error {
  constructor() {
    super("The Chat request is too long for the bridge.");
    this.name = "ChatMessageTooLongError";
  }
}

// biome-ignore lint/style/useConsistentTypeDefinitions: the bridge takes JSON records, which an interface is not assignable to.
export type ChatRelayRequest = {
  body: string | null;
  headers: Record<string, string>;
  id: string;
  method: string;
  path: string;
};

export interface ChatRelayResponse {
  headers: [string, string][];
  id: string;
  status: number;
}

export interface ChatRelayBridge {
  cancel: (id: string) => Promise<void>;
  cancelAll: () => Promise<void>;
  onData: (callback: (event: { data: string; id: string }) => void) => void;
  onEnd: (callback: (event: { id: string; ok: boolean }) => void) => void;
  onResponse: (callback: (event: ChatRelayResponse) => void) => void;
  send: (request: ChatRelayRequest) => Promise<void>;
}

interface OpenRequest {
  data: (bytes: Uint8Array<ArrayBuffer>) => void;
  end: (ok: boolean) => void;
  response: (event: ChatRelayResponse) => void;
}

const noBodyStatuses = new Set([204, 205, 304]);

/** The error WebKit's own `fetch` gives, which eve's client retries on. */
function connectionLost(): TypeError {
  return new TypeError("Load failed");
}

function decodeBase64(data: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("Aborted", "AbortError");
}

export function createChatRelayFetch(
  bridge: ChatRelayBridge,
  inner: typeof fetch,
  newId: () => string = () => crypto.randomUUID()
): typeof fetch {
  const open = new Map<string, OpenRequest>();
  bridge.onResponse((event) => open.get(event.id)?.response(event));
  bridge.onData((event) => open.get(event.id)?.data(decodeBase64(event.data)));
  bridge.onEnd((event) => open.get(event.id)?.end(event.ok));

  const relay = (url: URL, init: RequestInit): Promise<Response> =>
    new Promise<Response>((resolve, reject) => {
      const { body = null, signal } = init;
      if (body !== null && typeof body !== "string") {
        reject(new TypeError("Chat takes text only."));
        return;
      }
      if (signal?.aborted) {
        reject(abortReason(signal));
        return;
      }

      const id = newId();
      const request: ChatRelayRequest = {
        body,
        headers: Object.fromEntries(new Headers(init.headers)),
        id,
        method: init.method ?? "GET",
        path: `${url.pathname}${url.search}`,
      };
      // The SDK answers a call that is too large without its id, so the page
      // would wait for that answer forever.
      if (jsonBytes(request) > bridgeCallBytes - bridgeWrapperBytes) {
        reject(new ChatMessageTooLongError());
        return;
      }
      let reply: ReadableStreamDefaultController<Uint8Array> | null = null;

      const settle = () => {
        open.delete(id);
        signal?.removeEventListener("abort", onAbort);
      };
      const fail = (error: unknown) => {
        settle();
        // Only one of the two still has a reader.
        reject(error);
        reply?.error(error);
      };
      const stop = () => {
        bridge.cancel(id).catch(() => undefined);
      };
      function onAbort() {
        stop();
        fail(signal ? abortReason(signal) : connectionLost());
      }
      signal?.addEventListener("abort", onAbort, { once: true });

      open.set(id, {
        data: (bytes) => reply?.enqueue(bytes),
        end: (ok) => {
          if (!ok) {
            fail(connectionLost());
            return;
          }
          settle();
          reply?.close();
        },
        response: ({ headers, status }) => {
          const stream = new ReadableStream<Uint8Array>({
            cancel: () => {
              settle();
              stop();
            },
            start: (controller) => {
              reply = controller;
            },
          });
          if (noBodyStatuses.has(status)) {
            reply = null;
            resolve(new Response(null, { headers, status }));
            return;
          }
          resolve(new Response(stream, { headers, status }));
        },
      });

      bridge.send(request).catch(() => {
        if (open.has(id)) {
          fail(connectionLost());
        }
      });
    });

  return (input, init) => {
    const text = input instanceof Request ? input.url : String(input);
    if (!text.startsWith(`${chatRelayOrigin}/`)) {
      return inner(input, init);
    }
    // eve passes the address and its options apart. A `Request` holds both.
    if (input instanceof Request) {
      return Promise.reject(new TypeError("Chat takes no Request object."));
    }
    return relay(new URL(text), init ?? {});
  };
}

/** Call once per page load, before the first request. */
export function installChatRelay(bridge: ChatRelayBridge): void {
  // A page that was reloaded left its streams open in Sage, and nobody reads
  // them any more. Sage takes calls in order, so this stops only those.
  bridge.cancelAll().catch(() => undefined);
  globalThis.fetch = createChatRelayFetch(
    bridge,
    globalThis.fetch.bind(globalThis)
  );
}
