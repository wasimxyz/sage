const MS_IN_S = 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function eventTime(event: Record<string, unknown>): number | null {
  if (!isRecord(event.meta) || typeof event.meta.at !== "string") {
    return null;
  }
  const time = Date.parse(event.meta.at);
  return Number.isNaN(time) ? null : time;
}

/** The id of the thinking part an event completes, or null for any other. */
function completedThoughtId(
  type: unknown,
  data: Record<string, unknown>
): string | null {
  if (type !== "content.completed" || data.kind !== "reasoning") {
    return null;
  }
  return typeof data.partId === "string" ? data.partId : null;
}

/**
 * How long the model thought, in whole seconds, by thinking part id. eve
 * writes a time on every event, and Chat saves the events, so a reopened chat
 * shows the times it showed live. A part's time runs from its model step's
 * `model.started` to the part's `content.completed`. That includes the wait
 * before the model's first token.
 *
 * Part ids are unique within a session, not within a chat. A part id that
 * shows up in two sessions of one log gets no time.
 */
export function thoughtSeconds(events: Iterable<unknown>): Map<string, number> {
  const seconds = new Map<string, number>();
  const sessionOf = new Map<string, number>();
  const shared = new Set<string>();
  let session = 0;
  let started = new Map<string, number>();

  for (const event of events) {
    if (!(isRecord(event) && isRecord(event.data))) {
      continue;
    }
    if (event.type === "session.started") {
      session += 1;
      started = new Map();
      continue;
    }
    const at = eventTime(event);
    const { runId } = event.data;
    if (at === null || typeof runId !== "string") {
      continue;
    }
    if (event.type === "model.started") {
      started.set(runId, at);
      continue;
    }
    const partId = completedThoughtId(event.type, event.data);
    if (partId === null) {
      continue;
    }
    const owner = sessionOf.get(partId);
    if (owner !== undefined && owner !== session) {
      shared.add(partId);
      continue;
    }
    const start = started.get(runId);
    if (start === undefined || at < start) {
      continue;
    }
    sessionOf.set(partId, session);
    seconds.set(partId, Math.round((at - start) / MS_IN_S));
  }
  for (const partId of shared) {
    seconds.delete(partId);
  }
  return seconds;
}

/**
 * Times from a chat's saved sessions joined with its live session's. A part
 * id both hold gets no time, as in `thoughtSeconds`.
 */
export function joinThoughtSeconds(
  earlier: ReadonlyMap<string, number>,
  later: ReadonlyMap<string, number>
): Map<string, number> {
  const joined = new Map(earlier);
  for (const [partId, value] of later) {
    if (earlier.has(partId)) {
      joined.delete(partId);
    } else {
      joined.set(partId, value);
    }
  }
  return joined;
}

export function sameThoughtSeconds(
  a: ReadonlyMap<string, number>,
  b: ReadonlyMap<string, number>
): boolean {
  if (a.size !== b.size) {
    return false;
  }
  for (const [partId, value] of a) {
    if (b.get(partId) !== value) {
      return false;
    }
  }
  return true;
}
