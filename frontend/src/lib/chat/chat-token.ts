export const chatTokenPollMs = 250;
export const chatTokenWaitMs = 30_000;

/** Sage's own Chat server never took its port, so nothing was sent. */
export class ChatNotListeningError extends Error {
  constructor() {
    super("Sage's Chat server is not listening.");
    this.name = "ChatNotListeningError";
  }
}

export interface ChatTokenWait {
  now?: () => number;
  /**
   * Reads `chat.agentToken`: null while Sage's Chat server is not listening,
   * and empty in a packaged app, where Sage adds the token itself.
   */
  read: () => Promise<string | null>;
  sleep?: (ms: number) => Promise<void>;
  /** 0 to fail at once when the server is not listening. */
  waitMs?: number;
}

/**
 * Waits until Chat can take one request, and gives the token to send with it.
 * Every request asks again, because the server can stop at any time. While it
 * starts or restarts, this waits, so nothing goes out.
 *
 * A message passes `waitMs: 0`. Nothing on screen says that it waits, and
 * neither Stop nor opening another chat could give its text back.
 */
export async function chatTokenForRequest({
  now = Date.now,
  read,
  sleep = (ms) =>
    new Promise((resolve) => {
      setTimeout(resolve, ms);
    }),
  waitMs = chatTokenWaitMs,
}: ChatTokenWait): Promise<string> {
  const deadline = now() + waitMs;
  for (;;) {
    // biome-ignore lint/performance/noAwaitInLoops: each read asks whether the server is up yet.
    const token = await read();
    if (token !== null) {
      return token;
    }
    if (now() >= deadline) {
      throw new ChatNotListeningError();
    }
    await sleep(chatTokenPollMs);
  }
}
