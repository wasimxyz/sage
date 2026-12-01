import type { TopicLine, TopicSaveInput } from "@/bridge";

import {
  hideLinePayload,
  pinLinePayload,
  showLinePayload,
  unpinLinePayload,
} from "./topic-edits.ts";

/** About you is page 0. */
export const aboutId = 0;

/** The words above the About you lists. Chat reads only what you add or write. */
export const aboutIntro =
  "Chat reads only what you add or write here. Dream suggests sentences from your journal and chats. Add the ones you want Chat to know.";

export const aboutHeadings = {
  dismissed: "Dismissed lines",
  known: "What Chat knows about you",
  suggested: "Suggested by Dream",
} as const;

export const knownEmptyText =
  "Chat knows nothing about you yet. Add a suggestion, or write a line below.";

export const suggestedEmptyText = "Dream has no suggestions right now.";

/** How many suggestions show before "Show more". */
export const suggestionsShownFirst = 12;

export interface AboutGroups {
  /** Lines you dismissed. They stay hidden, so Dream does not suggest them again. */
  dismissed: TopicLine[];
  /** Lines you wrote, edited, or added: what Chat reads. */
  known: TopicLine[];
  /** Sentences Dream picked that nobody added or dismissed. */
  suggested: TopicLine[];
}

/**
 * About you's lines in the three lists the page shows. Each list keeps the
 * order the native side sent, which is newest first.
 */
export function groupAboutLines(lines: readonly TopicLine[]): AboutGroups {
  const groups: AboutGroups = { dismissed: [], known: [], suggested: [] };
  for (const line of lines) {
    if (line.hidden) {
      groups.dismissed.push(line);
    } else if (line.suggested) {
      groups.suggested.push(line);
    } else {
      groups.known.push(line);
    }
  }
  return groups;
}

/**
 * The suggestions on show. Folded, it is the newest few. `folded` is how many
 * that leaves out, and zero when everything shows.
 */
export function visibleSuggestions(
  suggested: readonly TopicLine[],
  expanded: boolean
): { canExpand: boolean; folded: number; shown: TopicLine[] } {
  const canExpand = suggested.length > suggestionsShownFirst;
  const shown =
    expanded || !canExpand
      ? [...suggested]
      : suggested.slice(0, suggestionsShownFirst);
  return { canExpand, folded: suggested.length - shown.length, shown };
}

/** "Show 3 more" or "Show fewer", the button under a folded list. */
export function suggestionsToggleLabel(
  folded: number,
  expanded: boolean
): string {
  return expanded ? "Show fewer" : `Show ${folded} more`;
}

/** Add: Chat reads the sentence from now on. */
export function addSuggestionPayload(lineId: number): TopicSaveInput {
  return pinLinePayload(aboutId, lineId);
}

/** Dismiss: the sentence is hidden, and Dream does not suggest it again. */
export function dismissSuggestionPayload(lineId: number): TopicSaveInput {
  return hideLinePayload(aboutId, lineId);
}

/** Show a dismissed sentence among the suggestions again. */
export function restoreSuggestionPayload(lineId: number): TopicSaveInput {
  return showLinePayload(aboutId, lineId);
}

export type RemoveKnownLine =
  /** A line you wrote is deleted, after you confirm. */
  | { kind: "delete"; payload: TopicSaveInput }
  /** A line you added goes back to the suggestions, with nothing to confirm. */
  | { kind: "unpin"; payload: TopicSaveInput };

/**
 * Remove on a line Chat reads. A line you wrote is deleted. A line Dream
 * picked, which you added or edited, is unpinned, so it goes back to the
 * suggestions. A line you edited gets Dream's sentence back, and your words
 * are gone.
 */
export function removeKnownLine(
  line: Pick<TopicLine, "id" | "origin">
): RemoveKnownLine {
  if (line.origin === "user") {
    return { kind: "delete", payload: hideLinePayload(aboutId, line.id) };
  }
  return { kind: "unpin", payload: unpinLinePayload(aboutId, line.id) };
}

export const toasts = {
  added: "Added. Chat can read this line now.",
  dismissed: "Dismissed. Find it under Dismissed lines.",
  unpinned: "Moved back to Suggested by Dream. Chat no longer reads it.",
} as const;
