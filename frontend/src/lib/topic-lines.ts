import type { TopicLine, TopicLineSource } from "@/bridge";

import { formatEntryDate } from "./format-date.ts";
import { toHash } from "./route.ts";
import { collapseText } from "./topic-edits.ts";

/** A topic's lines in the two lists the page shows. Hidden lines keep their order. */
export function splitLines(lines: readonly TopicLine[]): {
  hidden: TopicLine[];
  visible: TopicLine[];
} {
  const hidden: TopicLine[] = [];
  const visible: TopicLine[] = [];
  for (const line of lines) {
    (line.hidden ? hidden : visible).push(line);
  }
  return { hidden, visible };
}

/** The newest day a source wrote the line, or null when no source did. */
export function latestSaidOn(
  sources: readonly TopicLineSource[]
): string | null {
  let latest: string | null = null;
  for (const source of sources) {
    if (
      source.saidOn.length > 0 &&
      (latest === null || source.saidOn > latest)
    ) {
      latest = source.saidOn;
    }
  }
  return latest;
}

export function sourceCountLabel(count: number): string {
  return count === 1 ? "1 source" : `${count} sources`;
}

/**
 * The line under a line's text: who wrote it, the newest day a source wrote
 * it, and how many sources say it. A line you wrote has no sources until a
 * later Dream line is the same sentence.
 */
export function lineMeta(line: TopicLine): string {
  const parts: string[] = [];
  if (line.origin === "user") {
    parts.push("You wrote this");
  } else if (line.edited) {
    parts.push("Edited by you");
  }
  const day = latestSaidOn(line.sources);
  if (day !== null) {
    parts.push(`Written ${formatEntryDate(day, { weekday: false })}`);
  }
  if (line.sourceCount > 0) {
    parts.push(sourceCountLabel(line.sourceCount));
  }
  return parts.join(" · ");
}

/** The address of the entry or chat a line came from. */
export function sourceHref(
  source: Pick<TopicLineSource, "id" | "type">
): string {
  const hash =
    source.type === "entry"
      ? toHash({ entryId: source.id, section: "journal" })
      : toHash({ chat: source.id, section: "chat" });
  return `#${hash}`;
}

/** The title a source link shows, or empty when the entry or chat is gone. */
export function sourceTitle(source: Pick<TopicLineSource, "title">): string {
  return collapseText(source.title);
}

/** What a source with no title reads as: "an entry that is gone". */
export function goneSourceLabel(type: TopicLineSource["type"]): string {
  return type === "entry" ? "an entry that is gone" : "a chat that is gone";
}

/** "entry" or "chat", the word between From and the title. */
export function sourceTypeLabel(type: TopicLineSource["type"]): string {
  return type === "entry" ? "entry" : "chat";
}

/** How many sources show before "Show all". */
export const sourcesShownFirst = 2;

/**
 * The sources a line shows. Folded, it shows the first few. `unlisted` is how
 * many sources say the line beyond the newest 20 the native side sends.
 */
export function visibleSources(
  line: Pick<TopicLine, "sourceCount" | "sources">,
  expanded: boolean
): {
  canExpand: boolean;
  shown: TopicLineSource[];
  unlisted: number;
} {
  const canExpand = line.sources.length > sourcesShownFirst;
  return {
    canExpand,
    shown: expanded ? line.sources : line.sources.slice(0, sourcesShownFirst),
    unlisted: Math.max(0, line.sourceCount - line.sources.length),
  };
}

const labelLimit = 48;

/** A short form of a line for a button's name, such as `Edit “Moved to Au…”`. */
export function lineLabel(text: string): string {
  const clean = collapseText(text);
  if (clean.length <= labelLimit) {
    return clean;
  }
  return `${clean.slice(0, labelLimit).trimEnd()}…`;
}
