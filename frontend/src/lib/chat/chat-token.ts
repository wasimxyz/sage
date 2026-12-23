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
  /** Reads `chat.agentToken`: null while Sage's Chat server is not listening. */
  read: () => Promise<string | null>;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * The agent token for one request to Chat. Every request asks for it again and
 * none keeps it, because Sage gives it out only while its own server holds
 * Chat's port, and another program can take the port at any time. While the
 * server starts or restarts, this waits, so nothing goes out.
 */
export async function chatTokenForRequest({
  now = Date.now,
  read,
  sleep = (ms) =>
    new Promise((resolve) => {
      setTimeout(resolve, ms);
    }),
}: ChatTokenWait): Promise<string> {
  const deadline = now() + chatTokenWaitMs;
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
