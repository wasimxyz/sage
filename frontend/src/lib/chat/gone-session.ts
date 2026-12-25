/** The stream a chat reads its session from. */
const sessionStream = /\/eve\/v1\/session\/[^/?]+\/stream(?:\?|$)/u;

/** What eve answers for a session its store does not have. */
const goneMessage = "Session not found.";

function errorText(body: string): unknown {
  try {
    const parsed: unknown = JSON.parse(body);
    return typeof parsed === "object" && parsed !== null && "error" in parsed
      ? parsed.error
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * eve's client asks again for about 38 seconds when a session's stream answers
 * `404`, because a hosted store can be slow to show a new session. Chat's
 * server runs on this Mac and saves a session before it answers with its id, so
 * here the session is gone: its files were deleted, or `eve dev` stopped. Chat
 * takes no message while it resumes, so the client gets `410 session_expired`
 * instead, which it does not retry, and Chat starts a new session at once.
 */
export function createGoneSessionFetch(
  inner: typeof fetch = (input, init) => globalThis.fetch(input, init)
): typeof fetch {
  return async (input, init) => {
    const response = await inner(input, init);
    const url = input instanceof Request ? input.url : String(input);
    if (response.status !== 404 || !sessionStream.test(url)) {
      return response;
    }
    const body = await response.text();
    const gone = errorText(body) === goneMessage;
    return new Response(
      gone
        ? JSON.stringify({
            code: "session_expired",
            error: goneMessage,
            ok: false,
          })
        : body,
      { headers: response.headers, status: gone ? 410 : 404 }
    );
  };
}
