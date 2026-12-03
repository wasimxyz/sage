import type { MemorySearchHit } from "@/bridge";
import type { Section } from "@/components/journal-context";

const whitespacePattern = /\s+/gu;

export type SearchTab = "all" | "conversations" | "journal" | "memories";

/**
 * The tab the dialog opens on: the results for the screen you are on. Chat
 * opens on Conversations, Journal on Journal, and Memories on Memories.
 */
export function searchTabFor(
  section: Section,
  memoryEnabled: boolean
): SearchTab {
  if (section === "journal") {
    return "journal";
  }
  if (section === "memories" && memoryEnabled) {
    return "memories";
  }
  return "conversations";
}

/**
 * The query the stored hits for this tab answer, or "" when the sources the
 * tab needs answer different queries. The dialog keeps these hits on screen
 * while the next query runs, so typing does not blank the list.
 */
export function settledSearchQuery(
  tab: SearchTab,
  journalQuery: string,
  conversationQuery: string,
  memoryQuery: string,
  memoryEnabled = true
): string {
  if (tab === "journal") {
    return journalQuery;
  }
  if (tab === "conversations") {
    return conversationQuery;
  }
  if (tab === "memories") {
    return memoryEnabled ? memoryQuery : "";
  }
  if (journalQuery !== conversationQuery) {
    return "";
  }
  if (memoryEnabled && memoryQuery !== journalQuery) {
    return "";
  }
  return journalQuery;
}

export function visibleHits<J, C, M>(
  tab: SearchTab,
  journalHits: readonly J[],
  conversationHits: readonly C[],
  memoryHits: readonly M[]
): (
  | { kind: "journal"; result: J }
  | { kind: "conversation"; result: C }
  | { kind: "memory"; result: M }
)[] {
  if (tab === "journal") {
    return journalHits.map((result) => ({ kind: "journal", result }));
  }
  if (tab === "conversations") {
    return conversationHits.map((result) => ({
      kind: "conversation",
      result,
    }));
  }
  if (tab === "memories") {
    return memoryHits.map((result) => ({ kind: "memory", result }));
  }
  return [
    ...journalHits.map((result) => ({ kind: "journal" as const, result })),
    ...conversationHits.map((result) => ({
      kind: "conversation" as const,
      result,
    })),
    ...memoryHits.map((result) => ({ kind: "memory" as const, result })),
  ];
}

/**
 * Where a Memories hit opens: About you for topic 0, or the topic's pane.
 */
export function memoryHitTarget(
  hit: Pick<MemorySearchHit, "topicId">
): { tab: "about" } | { tab: "topics"; topicId: number } {
  return hit.topicId === 0
    ? { tab: "about" }
    : { tab: "topics", topicId: hit.topicId };
}

/**
 * The line under a Memories hit's name. A name match needs none. Another name
 * says so, and a note is told from a line.
 */
export function memoryHitDetail(
  hit: Pick<MemorySearchHit, "excerpt" | "matched">
): string {
  const excerpt = hit.excerpt.trim().replace(whitespacePattern, " ");
  if (hit.matched === "name" || excerpt.length === 0) {
    return "";
  }
  if (hit.matched === "otherName") {
    return `Also called ${excerpt}`;
  }
  return hit.matched === "note" ? `Your notes: ${excerpt}` : excerpt;
}
