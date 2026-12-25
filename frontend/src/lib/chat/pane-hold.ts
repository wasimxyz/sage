/** The longest a pane keeps its place for a message that is on its way. */
export const paneHoldMs = 2000;

export interface PaneHold {
  /**
   * Runs `run` now, or once every hold has ended. Calls made while a pane
   * holds run in the order they were made.
   */
  after: (run: () => void) => void;
  /** Keeps the pane until `until` settles, or for `ms` at most. */
  hold: (until: Promise<unknown>) => void;
}

/**
 * Keeps the open chat in place while it sends a message.
 *
 * A message is part of its chat only once the chat has saved the session the
 * Chat server made for it. Until then, another chat in the pane would cut the
 * message off: the pane's saves stop, eve cancels the request, and the server
 * may already hold a session that no chat points to. So New chat and opening
 * another chat wait here for the send. That is a few hundredths of a second,
 * and never longer than `ms`, so a send that hangs cannot hold the pane.
 */
export function createPaneHold({
  ms = paneHoldMs,
  sleep = (wait: number) =>
    new Promise<void>((resolve) => {
      setTimeout(resolve, wait);
    }),
}: {
  ms?: number;
  sleep?: (ms: number) => Promise<void>;
} = {}): PaneHold {
  const holds = new Set<Promise<void>>();
  const after = (run: () => void): void => {
    if (holds.size === 0) {
      run();
      return;
    }
    // A hold that started meanwhile is waited for too.
    Promise.all(holds)
      .then(() => after(run))
      .catch(() => undefined);
  };
  return {
    after,
    hold(until) {
      const settled = until.then(
        () => undefined,
        () => undefined
      );
      const held: Promise<void> = Promise.race([settled, sleep(ms)]).then(
        () => {
          holds.delete(held);
        }
      );
      holds.add(held);
    },
  };
}
