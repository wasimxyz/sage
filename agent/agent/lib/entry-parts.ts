// eve sends the model at most 48,000 bytes of one tool result and cuts the
// middle out of a longer one. The model could not ask for what is missing, so
// a long entry comes in parts that each fit, with room to spare for its title,
// its date, and the note.
const maxPartBytes = 40_000;

const whitespace = /\s/u;

// What `text` takes up in the result, which eve measures as JSON.
function jsonBytes(text: string): number {
  return Buffer.byteLength(JSON.stringify(text)) - 2;
}

// Splits `body` into pieces of at most `max` JSON bytes. A piece ends after a
// line break, or after a space when no line ends in its second half. The
// pieces joined together are `body`.
export function splitBody(body: string, max = maxPartBytes): string[] {
  if (jsonBytes(body) <= max) {
    return [body];
  }
  const pieces: string[] = [];
  let start = 0;
  let bytes = 0;
  let lineEnd = 0;
  let wordEnd = 0;
  let at = 0;
  // Goes by code point, so an emoji is never cut in two.
  for (const char of body) {
    const size = jsonBytes(char);
    if (bytes + size > max && at > start) {
      const half = start + (at - start) / 2;
      const end = [lineEnd, wordEnd].find((place) => place > half) ?? at;
      pieces.push(body.slice(start, end));
      bytes = jsonBytes(body.slice(end, at));
      start = end;
    }
    bytes += size;
    at += char.length;
    if (char === "\n") {
      lineEnd = at;
    } else if (whitespace.test(char)) {
      wordEnd = at;
    }
  }
  pieces.push(body.slice(start));
  return pieces;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// One entry as the model reads it. An entry that fits comes back as it is. A
// longer one comes back with one part of its body, which part that is, and how
// to read the next.
export function entryPart(entry: unknown, wanted = 1): unknown {
  if (!(isRecord(entry) && typeof entry.body === "string")) {
    return entry;
  }
  const pieces = splitBody(entry.body);
  const count = pieces.length;
  if (wanted > count) {
    throw new Error(
      count === 1
        ? "This entry has only one part. Leave out part."
        : `This entry has ${count} parts. Pass a part from 1 to ${count}.`
    );
  }
  if (count === 1) {
    return entry;
  }
  return {
    ...entry,
    body: pieces[wanted - 1],
    note:
      wanted < count
        ? `This is part ${wanted} of ${count} of a long entry. To read on, call get_journal_entry with the same id and part ${wanted + 1}.`
        : `This is part ${wanted} of ${count}, the end of a long entry.`,
    part: wanted,
    parts: count,
  };
}
