"use client";

import type { ReactNode } from "react";

import { Tool, ToolHeader } from "@/components/ai-elements/tool";
import { toolHeaderClassName } from "@/components/chat/journal-tool-cards";
import {
  CollapsibleContent,
  collapsibleHeightMotion,
} from "@/components/ui/collapsible";
import { type AssistantRun, toolRunParts } from "@/lib/chat/assistant-runs";
import {
  liveToolGroupTitle,
  toolGroupTitle,
} from "@/lib/chat/tool-group-title";

/**
 * Tool rows that came one after the other, folded into one closed row. While
 * the reply can still add to it (`live`), its title says what the model does
 * now. Once it is done, the title sums up every call. Open it to see each row,
 * with the thinking between and after them.
 */
export function ToolGroup({
  children,
  live,
  runs,
}: {
  children: ReactNode;
  live: boolean;
  runs: AssistantRun[];
}) {
  const summary = toolGroupTitle(toolRunParts(runs));
  const state = live ? "running" : summary.state;
  const title = live ? liveToolGroupTitle(runs) : summary.title;
  return (
    <Tool data-tool-group="" data-tool-state={state}>
      <ToolHeader
        className={toolHeaderClassName}
        state={state}
        title={title}
        toolName="tools"
      />
      <CollapsibleContent className={collapsibleHeightMotion}>
        <div className="flex flex-col gap-1 pt-1">{children}</div>
      </CollapsibleContent>
    </Tool>
  );
}
