/** Where the next page of `embeddings.pending` starts: after these ids. */
export interface PendingCursor {
  entryAfter: number;
  lineAfter: number;
  summaryAfter: number;
}

/** One answer of `embeddings.pending`. */
export interface PendingPage {
  /** Chats with messages the chat search can't see yet. */
  chatIds: number[];
  entryIds: number[];
  /** Dream's lines with no vector, after the embedding model changed. */
  lineIds: number[];
  /** Another page of entries follows this one. */
  moreEntries: boolean;
  /** Another page of lines follows this one. */
  moreLines: boolean;
  /** Another page of summaries follows this one. */
  moreSummaries: boolean;
  /** Entries whose summary vector needs embedding again. */
  summaryIds: number[];
}

export interface PendingEmbeddings {
  chatIds: number[];
  entryIds: number[];
  lineIds: number[];
  summaryIds: number[];
}

/** Each page holds up to 4,096 ids, so this covers 262,144 entries. */
const maxPages = 64;

/**
 * Reads every page of `embeddings.pending`. Sage answers at most one page of
 * entries, one of summaries, and one of lines at a time, so a long journal
 * never fails the call. A page that says more follows but holds nothing to
 * continue from ends the read, so a bad answer cannot loop it. Chats come
 * once, from the first page, because Sage lists the same due chats on every
 * page.
 */
export async function collectPendingEmbeddings(
  readPage: (after: PendingCursor) => Promise<PendingPage>
): Promise<PendingEmbeddings> {
  const entryIds: number[] = [];
  const summaryIds: number[] = [];
  const lineIds: number[] = [];
  let chatIds: number[] = [];
  const after: PendingCursor = { entryAfter: 0, lineAfter: 0, summaryAfter: 0 };
  for (let round = 0; round < maxPages; round += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: each page starts after the last id of the one before
    const page = await readPage({ ...after });
    if (round === 0) {
      ({ chatIds } = page);
    }
    entryIds.push(...page.entryIds);
    summaryIds.push(...page.summaryIds);
    lineIds.push(...page.lineIds);
    const lastEntry = page.entryIds.at(-1);
    const lastSummary = page.summaryIds.at(-1);
    const lastLine = page.lineIds.at(-1);
    const continueEntries = page.moreEntries && lastEntry !== undefined;
    const continueSummaries = page.moreSummaries && lastSummary !== undefined;
    const continueLines = page.moreLines && lastLine !== undefined;
    if (!(continueEntries || continueSummaries || continueLines)) {
      break;
    }
    // Every cursor moves past what was read. A list that has ended must not
    // be read again from where it was, or the next page would repeat its ids.
    if (lastEntry !== undefined) {
      after.entryAfter = lastEntry;
    }
    if (lastSummary !== undefined) {
      after.summaryAfter = lastSummary;
    }
    if (lastLine !== undefined) {
      after.lineAfter = lastLine;
    }
  }
  return { chatIds, entryIds, lineIds, summaryIds };
}
