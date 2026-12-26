/** The longest a pane keeps its place for a message that is on its way. */
export const paneHoldMs = 2000;

export interface PaneHold {
  /**
   * Runs `change` now, or once every hold has ended. Changes that wait run in
   * the order they were made, one right after the other. When the message was
   * not kept, they are dropped, except those with `always`.
   */
  after: (change: () => void, options?: { always?: boolean }) => void;
  /**
   * Keeps the pane until `kept` settles, or for `ms` at most. `kept` is true
   * when the message is part of its chat. Running out of time counts as not
   * kept.
   */
  hold: (kept: Promise<boolean>) => void;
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
 *
 * When the send fails, its text is back in the box with the reason above it.
 * Another chat in the pane would clear both, so what waited is dropped and the
 * chat stays.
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
  let holds = 0;
  let waiting: { always: boolean; change: () => void }[] = [];
  const end = (kept: boolean): void => {
    holds -= 1;
    if (!kept) {
      waiting = waiting.filter(({ always }) => always);
    }
    if (holds > 0) {
      return;
    }
    const ready = waiting;
    waiting = [];
    for (const { change } of ready) {
      change();
    }
  };
  return {
    after(change, { always = false } = {}) {
      if (holds === 0) {
        change();
        return;
      }
      waiting.push({ always, change });
    },
    hold(kept) {
      holds += 1;
      Promise.race([kept, sleep(ms).then(() => false)]).then(end, () =>
        end(false)
      );
    },
  };
}
