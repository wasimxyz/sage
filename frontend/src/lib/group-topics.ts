import type { TopicKind, TopicSummary } from "@/bridge";

import { formatSidebarAge } from "./format-date.ts";

/** The Topics list in its three parts. Each part is newest mention first. */
export interface TopicGroups {
  /** Hidden topics, with a Show action. */
  hidden: TopicSummary[];
  /** Visible topics with no page yet: "Mentioned less often". */
  lessOften: TopicSummary[];
  /** Visible topics with a page. */
  withPage: TopicSummary[];
}

/**
 * Splits the topics by what the list shows for each. A hidden topic is only
 * in Hidden, even when it once had a page. Within a part, the topic mentioned
 * most recently comes first, a topic never mentioned comes last, and a tie
 * goes by name and then id, so the order does not move between refreshes.
 */
export function groupTopics(topics: readonly TopicSummary[]): TopicGroups {
  const groups: TopicGroups = { hidden: [], lessOften: [], withPage: [] };
  for (const topic of topics) {
    if (topic.hidden) {
      groups.hidden.push(topic);
    } else if (topic.hasPage) {
      groups.withPage.push(topic);
    } else {
      groups.lessOften.push(topic);
    }
  }
  groups.hidden.sort(compareNewestMention);
  groups.lessOften.sort(compareNewestMention);
  groups.withPage.sort(compareNewestMention);
  return groups;
}

function compareNewestMention(left: TopicSummary, right: TopicSummary): number {
  const leftDay = left.lastMentionedOn ?? "";
  const rightDay = right.lastMentionedOn ?? "";
  if (leftDay !== rightDay) {
    return rightDay.localeCompare(leftDay);
  }
  const byName = left.name.localeCompare(right.name, "en", {
    sensitivity: "base",
  });
  return byName === 0 ? left.id - right.id : byName;
}

export function findTopic(
  topics: readonly TopicSummary[],
  id: number | null
): TopicSummary | null {
  if (id === null) {
    return null;
  }
  return topics.find((topic) => topic.id === id) ?? null;
}

const kindLabels: Record<TopicKind, string> = {
  person: "Person",
  pet: "Pet",
  place: "Place",
  project: "Project",
};

/** The kinds in the order the Add a topic form lists them. */
export const topicKinds: readonly TopicKind[] = [
  "person",
  "place",
  "pet",
  "project",
];

export function topicKindLabel(kind: TopicKind): string {
  return kindLabels[kind];
}

export function isTopicKind(value: unknown): value is TopicKind {
  return topicKinds.some((kind) => kind === value);
}

/** "No mentions", "1 mention", or "12 mentions". */
export function mentionCountLabel(count: number): string {
  if (count <= 0) {
    return "No mentions";
  }
  return count === 1 ? "1 mention" : `${count} mentions`;
}

/**
 * When a topic was last mentioned, in the words the sidebar uses for a day:
 * "Mentioned today", "Mentioned yesterday", "Mentioned 3 days ago". Empty
 * when no source names the topic.
 */
export function lastMentionedLabel(
  day: string | null,
  now = new Date()
): string {
  if (day === null || day.length === 0) {
    return "";
  }
  const age = formatSidebarAge(day, now);
  if (age === "Today" || age === "Yesterday") {
    return `Mentioned ${age.toLowerCase()}`;
  }
  return `Mentioned ${age}`;
}
