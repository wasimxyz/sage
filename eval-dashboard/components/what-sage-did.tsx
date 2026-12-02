import { ChevronRightIcon } from "lucide-react";
import { InfoTip } from "@/components/info-tip";
import { StepsSection } from "@/components/turn-details";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import type {
  SageStep,
  TurnDetailsView,
  WhatSageDid as WhatSageDidSteps,
} from "@/lib/reports/details-view.ts";
import { formatMs } from "@/lib/reports/format.ts";
import { excerptOf, replyTiming } from "@/lib/reports/reader-view.ts";
import type { ReportTurn } from "@/lib/reports/sweep-types.ts";
import { cn } from "@/lib/utils";

const tip =
  "Sage's steps before the reply, in order, with time from the start of the turn. Open Thinking to read its reasoning.";

/** A stretch of thinking or narration: closed it shows the start, open it shows all of it. */
function Words({ step, title }: { step: SageStep; title: string }) {
  const named =
    step.durationMs === null ? title : `${title}, ${formatMs(step.durationMs)}`;
  const { text } = step;
  return (
    <Collapsible className="group">
      <CollapsibleTrigger className="w-full text-left [&::-webkit-details-marker]:hidden">
        <span className="flex items-center gap-1 font-semibold">
          <ChevronRightIcon
            aria-hidden="true"
            className="text-faint size-3.5 flex-none transition-transform group-data-[open]:rotate-90"
          />
          {named}
        </span>
        {text === undefined || text.length === 0 ? null : (
          <span className="text-muted-foreground mt-0.5 block pl-[18px] group-data-[open]:hidden">
            “{excerptOf(text)}”
          </span>
        )}
      </CollapsibleTrigger>
      <CollapsibleContent>
        {text === undefined || text.length === 0 ? (
          <p className="text-muted-foreground mt-0.5 pl-[18px] italic">
            The text was not saved.
          </p>
        ) : (
          <p className="text-subtle-foreground mt-1 pl-[18px] whitespace-pre-wrap">
            {text}
          </p>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

function ToolStep({ step }: { step: SageStep }) {
  const { tool } = step;
  if (tool === undefined) {
    return null;
  }
  const failed = tool.outcome !== "completed";
  return (
    <div>
      <div className="bg-row-hover rounded-md px-2.5 py-2 font-mono text-[12.5px] break-words">
        {tool.name}
        {tool.args.length > 0 ? ` { ${tool.args} }` : ""}
        {step.durationMs === null ? null : (
          <span className="text-faint ml-2">{formatMs(step.durationMs)}</span>
        )}
      </div>
      {tool.result.length > 0 ? (
        <div className="text-subtle-foreground mt-1.5 break-words">
          {tool.result}
        </div>
      ) : null}
      {failed ? (
        <div className="bg-fail-soft text-fail-strong mt-1.5 inline-flex rounded-md px-2 py-0.5 text-xs">
          The call ended: {tool.outcome}
        </div>
      ) : null}
    </div>
  );
}

function StepBody({ step }: { step: SageStep }) {
  switch (step.kind) {
    case "thinking":
      return <Words step={step} title="Thinking" />;
    case "narration":
      return <Words step={step} title="Narration" />;
    case "tool":
      return <ToolStep step={step} />;
    default:
      return (
        <span className="font-semibold">
          Wrote the reply
          {step.durationMs === null ? "" : `, ${formatMs(step.durationMs)}`}
        </span>
      );
  }
}

/**
 * The steps Sage took before and while it wrote one reply: thinking, tool calls
 * with their arguments and the first line of the result, and the reply, each
 * with the time it started. Without a details file the steps are the report's
 * tool calls, with no times. The raw events are one fold below.
 */
export function WhatSageDid({
  details,
  did,
  turn,
}: {
  details?: TurnDetailsView;
  /** The steps, from `whatSageDid`. */
  did: WhatSageDidSteps;
  turn: Pick<ReportTurn, "firstVisibleMs" | "totalMs">;
}) {
  const timing = replyTiming(turn);
  const saved = (details?.timeline.length ?? 0) > 0;
  // Without a details file no step has a time, so the time column is left out.
  const timed = did.steps.some((step) => step.atMs !== null);
  return (
    <div className="border-line rounded-[10px] border">
      <div className="border-line text-muted-foreground flex flex-wrap items-center justify-between gap-2 border-b px-3.5 py-2.5 text-xs">
        <span className="text-foreground flex items-center font-semibold">
          What Sage did
          <InfoTip label="About these steps">{tip}</InfoTip>
        </span>
        {timing.length > 0 ? (
          <span className="tabular-nums">{timing}</span>
        ) : null}
      </div>
      <div className="px-3.5 py-3 text-[13px]">
        {did.steps.length === 0 ? (
          <p className="text-muted-foreground">
            {saved
              ? "Sage replied without using a tool."
              : "No tool calls. Thinking and times were not saved."}
          </p>
        ) : (
          <ol className="flex flex-col">
            {did.steps.map((step, index) => (
              <li
                className={cn(
                  "grid gap-x-2 pb-3 last:pb-0 sm:gap-x-2.5",
                  timed
                    ? "grid-cols-[44px_14px_minmax(0,1fr)] sm:grid-cols-[56px_18px_minmax(0,1fr)]"
                    : "grid-cols-[14px_minmax(0,1fr)] sm:grid-cols-[18px_minmax(0,1fr)]"
                )}
                // biome-ignore lint/suspicious/noArrayIndexKey: the steps come in order and never reorder
                key={`${step.kind}-${index}`}
              >
                {timed ? (
                  <span className="text-faint tabular-nums">
                    {step.atMs === null ? "" : formatMs(step.atMs)}
                  </span>
                ) : null}
                <span
                  aria-hidden="true"
                  className={cn(
                    "mt-[5px] block size-[9px] rounded-full",
                    step.tool !== undefined && step.tool.outcome !== "completed"
                      ? "bg-fail"
                      : "bg-muted-foreground/50"
                  )}
                />
                <StepBody step={step} />
              </li>
            ))}
          </ol>
        )}
        {saved && details !== undefined ? (
          <div className="mt-3">
            <StepsSection timeline={details.timeline} />
          </div>
        ) : null}
      </div>
    </div>
  );
}
