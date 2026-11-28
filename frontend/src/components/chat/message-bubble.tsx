"use client";

import type { EveMessage, EveMessagePart, EveToolPart } from "eve/react";
import { memo, type ReactNode, use } from "react";

import { MessageResponse } from "@/components/ai-elements/message";
import {
  Reasoning,
  ReasoningContent,
  ReasoningTrigger,
} from "@/components/ai-elements/reasoning";
import {
  Tool,
  ToolContent,
  ToolHeader,
  ToolInput,
  ToolOutput,
} from "@/components/ai-elements/tool";
import {
  ChatReadToolCard,
  renderChatSearchCard,
} from "@/components/chat/chat-tool-cards";
import {
  JournalReadToolCard,
  renderJournalSearchCard,
} from "@/components/chat/journal-tool-cards";
import { ThoughtSecondsContext } from "@/components/chat/thought-seconds-context";
import { ToolGroup } from "@/components/chat/tool-group";
import {
  ASSISTANT_CARD_MARGIN,
  ASSISTANT_PROSE_INSET,
  ASSISTANT_PROSE_SPACING,
} from "@/components/chat/transcript-column";
import { assistantPartIsVisible } from "@/lib/chat/assistant-pending";
import {
  type AssistantRun,
  assistantRuns,
  groupToolRuns,
} from "@/lib/chat/assistant-runs";
import {
  readChatToolName,
  searchChatsToolName,
  searchJournalToolName,
  searchMemoriesToolName,
  toolPartFailed,
  toolPartName,
} from "@/lib/chat/tool-part";
import { cn } from "@/lib/utils";

export interface MessageBubbleProps {
  message: EveMessage;
}

const BUBBLE_CONTAINMENT =
  "[content-visibility:auto] [contain-intrinsic-size:auto_240px]";
const SEARCH_FOCUS_RING =
  "transition-shadow duration-500 data-[search-focus]:ring-2 data-[search-focus]:ring-ring/70 data-[search-focus]:[content-visibility:visible]";

function ChatMessageBubble({ message }: MessageBubbleProps) {
  if (message.role === "user") {
    return <UserMessage message={message} />;
  }
  return <AssistantMessage message={message} />;
}

export const MessageBubble = memo(ChatMessageBubble);
MessageBubble.displayName = "MessageBubble";

function UserMessage({ message }: { message: EveMessage }) {
  const body = userText(message);
  if (body.length === 0) {
    return null;
  }
  // Your messages sit at the right, as in a text chat.
  return (
    <div className="flex w-full justify-end">
      <div
        className={cn(
          "bg-bubble text-foreground w-fit max-w-[80%] rounded-2xl px-4 py-3 text-sm break-words whitespace-pre-wrap",
          BUBBLE_CONTAINMENT,
          SEARCH_FOCUS_RING
        )}
        data-message-id={message.id}
        data-role="user"
      >
        {body}
      </div>
    </div>
  );
}

function AssistantMessage({ message }: { message: EveMessage }) {
  const nodes: ReactNode[] = [];
  const rows = groupToolRuns(assistantRuns(message.parts));
  const streaming = message.metadata?.status === "streaming";

  for (const [index, row] of rows.entries()) {
    if (row.kind === "tools") {
      nodes.push(
        <ToolGroup
          key={`${message.id}-tools-${runKey(row.runs[0])}`}
          // Text after a group ends it, so only the last row can still grow.
          live={streaming && index === rows.length - 1}
          runs={row.runs}
        >
          {row.runs.map((run) => renderRun(run, message.id))}
        </ToolGroup>
      );
    } else {
      nodes.push(renderRun(row, message.id));
    }
  }
  if (nodes.every((node) => node === null)) {
    return null;
  }
  return (
    <div className="flex w-full justify-start" data-role="assistant">
      <div
        className={cn(
          "flex w-full flex-col gap-1 rounded-2xl",
          BUBBLE_CONTAINMENT,
          SEARCH_FOCUS_RING
        )}
        data-message-id={message.id}
      >
        {nodes}
      </div>
    </div>
  );
}

type ReasoningRun = Extract<AssistantRun, { kind: "reasoning" }>;

// Keyed by eve's ids where it gives them, because `thinkingFirst` can move a
// part ahead of others, which changes its index.
function runKey(run: AssistantRun): string {
  if (run.kind === "reasoning") {
    return `reasoning-${run.ids[0] ?? run.index}`;
  }
  if (run.kind === "reads") {
    return `reads-${run.parts[0].callId}`;
  }
  const { part } = run;
  if (part.type === "tool") {
    return `tool-${part.callId}`;
  }
  const id = part.type === "text" ? part.id : undefined;
  return `${part.type}-${id ?? run.index}`;
}

function renderRun(run: AssistantRun, messageId: string): ReactNode {
  const key = `${messageId}-${runKey(run)}`;
  if (run.kind === "reasoning") {
    return <ReasoningRow key={key} run={run} />;
  }
  if (run.kind === "reads") {
    return run.toolName === readChatToolName ? (
      <ChatReadToolCard key={key} parts={run.parts} />
    ) : (
      <JournalReadToolCard key={key} parts={run.parts} />
    );
  }
  return renderAssistantPart(run.part, key);
}

// A row's parts come from one model step, so its last part ends its time.
function ReasoningRow({ run }: { run: ReasoningRun }) {
  const times = use(ThoughtSecondsContext);
  let seconds = 0;
  for (const id of run.ids) {
    seconds = Math.max(seconds, times.get(id) ?? 0);
  }
  return (
    <Reasoning
      className={ASSISTANT_PROSE_INSET}
      duration={seconds}
      isStreaming={run.streaming}
    >
      <ReasoningTrigger />
      <ReasoningContent>{run.texts.join("\n\n")}</ReasoningContent>
    </Reasoning>
  );
}

function renderAssistantPart(part: EveMessagePart, key: string): ReactNode {
  if (part.type === "text") {
    if (!assistantPartIsVisible(part)) {
      return null;
    }
    return (
      <MessageResponse
        className={cn(
          "size-auto text-sm",
          ASSISTANT_PROSE_SPACING,
          ASSISTANT_PROSE_INSET
        )}
        isAnimating={part.state === "streaming"}
        key={key}
      >
        {part.text}
      </MessageResponse>
    );
  }
  if (part.type === "tool" && part.hidden !== true) {
    return <ToolCallBlock key={key} part={part} />;
  }
  return null;
}

function ToolCallBlock({ part }: { part: EveToolPart }) {
  const name = toolPartName(part);
  if (name === searchJournalToolName || name === searchChatsToolName) {
    const card =
      name === searchJournalToolName
        ? renderJournalSearchCard(part)
        : renderChatSearchCard(part);
    if (card) {
      return card;
    }
  }

  const isError = toolPartFailed(part);
  const title = toolLabel(part);
  return (
    <Tool
      className={cn("mb-0", isError && "border-dragon/40")}
      data-tool-name={toolPartName(part)}
      data-tool-state={part.state}
    >
      <ToolHeader
        isError={isError}
        state={part.state}
        title={title}
        toolName={part.name}
      />
      <ToolContent
        className={cn(ASSISTANT_CARD_MARGIN, "text-muted-foreground")}
      >
        <div className="flex flex-col gap-4">
          <ToolInput input={part.input} />
          <ToolOutput
            errorText={
              part.state === "failed" ? part.error?.message : undefined
            }
            output={part.state === "completed" ? part.output : undefined}
          />
        </div>
      </ToolContent>
    </Tool>
  );
}

function userText(message: EveMessage): string {
  const chunks: string[] = [];
  for (const part of message.parts) {
    if (part.type === "text") {
      chunks.push(part.text);
    }
  }
  return chunks.join("");
}

function toolLabel(part: EveToolPart): string {
  const name = toolPartName(part);
  if (name === searchMemoriesToolName) {
    return part.state === "failed"
      ? "Memory search failed"
      : "Searched memories";
  }
  if (part.state === "failed") {
    return `${name} failed`;
  }
  if (part.state === "completed") {
    return `Used ${name}`;
  }
  return `Using ${name}`;
}
