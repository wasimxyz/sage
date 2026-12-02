// Cuts a text into plain parts and quoted parts. The Dream page uses it to mark
// an unsupported claim in its source, and the Reader uses it to mark the words
// a failed check quotes in a reply.

export interface QuoteMark<K> {
  /** What the caller calls this mark: a claim number, a check id. */
  key: K;
  /** The words to find in the text. */
  quote: string;
}

export interface HighlightSegment<K> {
  /** The mark's key when the segment is a quoted part. */
  key?: K;
  /** Where the segment starts in the text. */
  start: number;
  text: string;
}

interface Range<K> {
  end: number;
  key: K;
  start: number;
}

function findQuote(text: string, quote: string): number {
  const exact = text.indexOf(quote);
  if (exact !== -1) {
    return exact;
  }
  return text.toLowerCase().indexOf(quote.toLowerCase());
}

/**
 * Cuts text into plain and quoted parts, one quoted part for each mark whose
 * quote is in it. A quote that is not there, or that overlaps an earlier one,
 * is left out and listed in `unplaced` by its key, so the caller can show its
 * reason on its own. A quote is found as written first, then ignoring case.
 */
export function highlightQuotes<K>(
  text: string,
  marks: readonly QuoteMark<K>[]
): { segments: HighlightSegment<K>[]; unplaced: K[] } {
  const ranges: Range<K>[] = [];
  const unplaced: K[] = [];
  for (const { key, quote } of marks) {
    const start = quote.length === 0 ? -1 : findQuote(text, quote);
    if (start === -1) {
      unplaced.push(key);
      continue;
    }
    ranges.push({ end: start + quote.length, key, start });
  }
  ranges.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: Range<K>[] = [];
  for (const range of ranges) {
    const last = kept.at(-1);
    if (last !== undefined && range.start < last.end) {
      unplaced.push(range.key);
    } else {
      kept.push(range);
    }
  }
  const segments: HighlightSegment<K>[] = [];
  let at = 0;
  for (const range of kept) {
    if (range.start > at) {
      segments.push({ start: at, text: text.slice(at, range.start) });
    }
    segments.push({
      key: range.key,
      start: range.start,
      text: text.slice(range.start, range.end),
    });
    at = range.end;
  }
  if (at < text.length) {
    segments.push({ start: at, text: text.slice(at) });
  }
  return { segments, unplaced };
}
