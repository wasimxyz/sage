/** How the last part of a send goes. A message sent again has only this part. */
export interface MessageDelivery {
  /** Settles once the server has taken the message. */
  send: () => Promise<void>;
  /**
   * The save of the session id the send brought, asked for after `send`. False
   * when that save failed.
   */
  sessionSaved: () => Promise<boolean>;
}

export interface MessageSteps extends MessageDelivery {
  /** Fails at once while Sage's Chat server is gone. */
  checkServer: () => Promise<unknown>;
  /** False once the pane has closed, as on a lock. */
  isPaneOpen: () => boolean;
  /** False for a new chat, which has no row until its first message. */
  isSaved: () => boolean;
  saveNewChat: () => Promise<void>;
}

/**
 * Sends a message, and answers whether it is part of its chat. It is once the
 * chat has saved the session id the server made for it.
 */
export async function deliverMessage({
  send,
  sessionSaved,
}: MessageDelivery): Promise<boolean> {
  await send();
  return await sessionSaved();
}

/** What Return does with a message, once it has left the box. */
export async function sendMessage({
  checkServer,
  isPaneOpen,
  isSaved,
  saveNewChat,
  ...delivery
}: MessageSteps): Promise<boolean> {
  // This comes first, so a message that cannot go out saves no new chat.
  await checkServer();
  if (isPaneOpen() && !isSaved()) {
    await saveNewChat();
  }
  // A pane that closed meanwhile sends nothing: no chat would show the message
  // or its reply.
  if (!isPaneOpen()) {
    return false;
  }
  return await deliverMessage(delivery);
}

export interface MessageOnItsWay {
  /**
   * Runs one try at sending the message. `onError` answers true when the
   * message will be sent again, so it is still on its way.
   */
  attempt: (
    send: () => Promise<boolean>,
    onError: (error: unknown) => boolean
  ) => Promise<void>;
  /** Ends it. `kept` is true when the message is part of its chat. */
  finish: (kept: boolean) => void;
  isActive: () => boolean;
  /** Starts it, at Return. Settles with `kept` when it ends. */
  start: () => Promise<boolean>;
}

/**
 * The message a chat is sending, from Return until it is part of the chat or
 * has failed. When the chat's session has ended, Chat sends the same message
 * again in a new one. That is a second try at one message, so the pane holds
 * this, not the part of it that a new session replaces.
 */
export function createMessageOnItsWay(): MessageOnItsWay {
  let settle: ((kept: boolean) => void) | null = null;
  const finish = (kept: boolean): void => {
    settle?.(kept);
    settle = null;
  };
  return {
    attempt: async (send, onError) => {
      try {
        finish(await send());
      } catch (error) {
        if (!onError(error)) {
          finish(false);
        }
      }
    },
    finish,
    isActive: () => settle !== null,
    start: () =>
      new Promise<boolean>((resolve) => {
        settle = resolve;
      }),
  };
}
