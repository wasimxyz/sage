function plural(count: number, one: string, many: string): string {
  return count === 1 ? `1 ${one}` : `${count} ${many}`;
}

/** What Dream got done, or null when it got nothing done. */
function resultSentence(topics: number, lines: number): string | null {
  if (lines > 0 && topics > 0) {
    return `Saved ${plural(lines, "line", "lines")} and found ${plural(topics, "topic", "topics")}.`;
  }
  if (lines > 0) {
    return `Saved ${plural(lines, "line", "lines")}.`;
  }
  if (topics > 0) {
    return `Found ${plural(topics, "topic", "topics")}.`;
  }
  return null;
}

/**
 * The toast when Dream finishes. It counts what is new and says nothing of
 * what is zero, so a run that found nothing never reads "Saved 0 lines".
 */
export function dreamFinishMessage(
  topics: number,
  lines: number,
  failures: number
): string {
  const result = resultSentence(topics, lines);
  if (failures > 0) {
    const head = `Dream finished with ${plural(failures, "failure", "failures")}.`;
    return result === null ? head : `${head} ${result}`;
  }
  return result === null
    ? "Dream finished. Nothing new."
    : `Dream finished. ${result}`;
}
