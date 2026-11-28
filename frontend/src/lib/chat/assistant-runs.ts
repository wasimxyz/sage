import type { EveMessagePart, EveToolPart } from "eve/client";

import { assistantPartIsVisible } from "./assistant-pending.ts";
import {
  readChatToolName,
  readEntryToolName,
  toolPartName,
} from "./tool-part.ts";

interface ReasoningRun {
  /** The ids of the run's thinking parts, which eve gives each part. */
  ids: string[];
  index: number;
  kind: "reasoning";
  /** The model step the run's reasoning came from. */
  stepIndex: number | undefined;
  streaming: boolean;
  texts: string[];
}

interface ReadsRun {
  kind: "reads";
  parts: EveToolPart[];
  /** `get_journal_entry` or `get_chat`. A run holds reads of one kind. */
  toolName: string;
}

const readToolNames = new Set([readChatToolName, readEntryToolName]);

interface PartRun {
  index: number;
  kind: "part";
  part: EveMessagePart;
}

export type AssistantRun = PartRun | ReadsRun | ReasoningRun;

interface ToolsRun {
  kind: "tools";
  /**
   * Tool rows and the thinking around them: at least one tool row and one
   * more row. Thinking at the end may still be streaming.
   */
  runs: AssistantRun[];
}

/** One row of an assistant message: a run, or a group of tool rows. */
export type AssistantRow = AssistantRun | ToolsRun;

type ReasoningPart = Extract<EveMessagePart, { type: "reasoning" }>;

/**
 * Adds a thinking part to the run of its model step, or starts a new run.
 * Returns the run that now holds the part.
 */
function addReasoning(
  runs: AssistantRun[],
  current: ReasoningRun | null,
  part: ReasoningPart,
  index: number
): ReasoningRun {
  const ids = part.id === undefined ? [] : [part.id];
  const streaming = part.state === "streaming";
  if (current !== null && current.stepIndex === part.stepIndex) {
    current.ids.push(...ids);
    current.texts.push(part.text);
    current.streaming = streaming;
    return current;
  }
  const run: ReasoningRun = {
    ids,
    index,
    kind: "reasoning",
    stepIndex: part.stepIndex,
    streaming,
    texts: [part.text],
  };
  runs.push(run);
  return run;
}

function stepOf(part: EveMessagePart): number | undefined {
  return "stepIndex" in part ? part.stepIndex : undefined;
}

/**
 * eve lists a message's parts in the order it marks them done, and it marks a
 * model step's thinking done only once the step's text and tool calls are
 * written. So a step's thinking comes after them, though the model wrote it
 * first. This moves each step's thinking back before the rest of its step.
 */
export function thinkingFirst(
  parts: readonly EveMessagePart[]
): EveMessagePart[] {
  const ordered: EveMessagePart[] = [];
  for (const part of parts) {
    const step = stepOf(part);
    let at = ordered.length;
    if (part.type === "reasoning" && step !== undefined) {
      while (
        at > 0 &&
        ordered[at - 1].type !== "reasoning" &&
        stepOf(ordered[at - 1]) === step
      ) {
        at -= 1;
      }
    }
    ordered.splice(at, 0, part);
  }
  return ordered;
}

/**
 * Groups an assistant message's parts into what Chat draws as one row each.
 * Consecutive reasoning parts of one model step become one thinking row, so a
 * streamed trace does not stack several "Thinking..." triggers. Reads of
 * journal entries, or of past chats, with nothing visible between them become
 * one row. Parts that show nothing, such as an empty text, do not split a
 * group of reads. Each step's thinking comes first, as `thinkingFirst`
 * explains, and `index` counts parts in that order.
 */
export function assistantRuns(
  parts: readonly EveMessagePart[]
): AssistantRun[] {
  const runs: AssistantRun[] = [];
  let reasoning: ReasoningRun | null = null;
  let reads: ReadsRun | null = null;

  for (const [index, part] of thinkingFirst(parts).entries()) {
    const visible = assistantPartIsVisible(part);
    if (part.type === "reasoning") {
      if (visible) {
        reads = null;
        reasoning = addReasoning(runs, reasoning, part, index);
      }
      continue;
    }
    // Any other part ends a thinking row, even one that shows nothing.
    reasoning = null;
    if (!visible) {
      continue;
    }
    const toolName = part.type === "tool" ? toolPartName(part) : "";
    if (part.type === "tool" && readToolNames.has(toolName)) {
      if (reads !== null && reads.toolName === toolName) {
        reads.parts.push(part);
      } else {
        reads = { kind: "reads", parts: [part], toolName };
        runs.push(reads);
      }
      continue;
    }
    reads = null;
    runs.push({ index, kind: "part", part });
  }
  return runs;
}

function isToolRun(run: AssistantRun): boolean {
  return (
    run.kind === "reads" || (run.kind === "part" && run.part.type === "tool")
  );
}

/**
 * Folds tool rows that come one after the other into one group, which Chat
 * draws as one closed row. Thinking before, between, and after the tool rows
 * joins the group, even while it streams, and text ends it. So a single tool
 * row with thinking next to it is a group. A tool row with only text around
 * it stays a row of its own, and so does thinking with no tool row next to it.
 */
export function groupToolRuns(runs: readonly AssistantRun[]): AssistantRow[] {
  const rows: AssistantRow[] = [];
  let span: AssistantRun[] = [];

  const flush = () => {
    if (span.length >= 2 && span.some(isToolRun)) {
      rows.push({ kind: "tools", runs: span });
    } else {
      rows.push(...span);
    }
    span = [];
  };

  for (const run of runs) {
    if (isToolRun(run) || run.kind === "reasoning") {
      span.push(run);
      continue;
    }
    flush();
    rows.push(run);
  }
  flush();
  return rows;
}

/** True while the thinking at the end of a group still streams. */
export function toolRunsThinking(runs: readonly AssistantRun[]): boolean {
  const last = runs.at(-1);
  return last?.kind === "reasoning" && last.streaming;
}

/** The tool calls in a group, in order. */
export function toolRunParts(runs: readonly AssistantRun[]): EveToolPart[] {
  const parts: EveToolPart[] = [];
  for (const run of runs) {
    if (run.kind === "reads") {
      parts.push(...run.parts);
    } else if (run.kind === "part" && run.part.type === "tool") {
      parts.push(run.part);
    }
  }
  return parts;
}
