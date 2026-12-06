import type { TopicSummary } from "@/bridge";

import { collapseText } from "./topic-edits.ts";

/** The topics you can fold into the open one: visible, and not itself. */
export function mergeCandidates(
  topics: readonly TopicSummary[],
  intoId: number
): TopicSummary[] {
  return topics
    .filter((topic) => topic.id !== intoId && !topic.hidden)
    .sort((left, right) => {
      const byName = left.name.localeCompare(right.name, "en", {
        sensitivity: "base",
      });
      return byName === 0 ? left.id - right.id : byName;
    });
}

/** Which topic folds into which. The open topic is the one that stays. */
export function mergeRequest(
  intoId: number,
  fromId: number
): { from: number; into: number } {
  return { from: fromId, into: intoId };
}

export interface Confirmation {
  confirmLabel: string;
  description: string;
  title: string;
}

/** The question before a merge. It names both topics and says which stays. */
export function mergeConfirmation(into: string, from: string): Confirmation {
  const keep = collapseText(into);
  const fold = collapseText(from);
  return {
    confirmLabel: "Merge",
    description: `Everything on “${fold}” moves to “${keep}”: its mentions, lines, other names, and notes. “${fold}” becomes another name for “${keep}”, and its page goes away. You cannot undo this.`,
    title: `Merge “${fold}” into “${keep}”?`,
  };
}

/**
 * The question before Hide or Delete. A topic you made is deleted for good.
 * A topic Dream made is hidden instead, so the next Dream does not make it
 * again.
 */
export function removeConfirmation(topic: {
  name: string;
  origin: TopicSummary["origin"];
}): Confirmation {
  const name = collapseText(topic.name);
  if (topic.origin === "user") {
    return {
      confirmLabel: "Delete",
      description: `This deletes “${name}” with its lines and notes. You cannot undo it.`,
      title: `Delete “${name}”?`,
    };
  }
  return {
    confirmLabel: "Hide",
    description: `Sage hides “${name}”, so Dream does not make it again. You can show it again under Hidden.`,
    title: `Hide “${name}”?`,
  };
}

/** The label of the pane's remove action: Hide for Dream's topic, Delete for yours. */
export function removeActionLabel(origin: TopicSummary["origin"]): string {
  return origin === "user" ? "Delete topic" : "Hide topic";
}

/** What the toast says once the answer to `memory.topicDelete` is in. */
export function removeToast(name: string, deleted: boolean): string {
  const clean = collapseText(name);
  return deleted
    ? `Deleted “${clean}”.`
    : `Hid “${clean}”. Find it under Hidden.`;
}

export function mergeToast(into: string, from: string): string {
  return `Merged “${collapseText(from)}” into “${collapseText(into)}”.`;
}

/** The question before you delete a line you wrote. Hiding a Dream line asks nothing. */
export function deleteLineConfirmation(): Confirmation {
  return {
    confirmLabel: "Delete",
    description: "This deletes the line you wrote. You cannot undo it.",
    title: "Delete this line?",
  };
}
