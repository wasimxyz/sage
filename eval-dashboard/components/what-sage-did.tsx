import { Chip } from "@/components/chip";
import { Folded } from "@/components/folded";
import { StepsSection } from "@/components/turn-details";
import type {
  SageStep,
  TurnDetailsView,
  WhatSageDid as WhatSageDidSteps,
} from "@/lib/reports/details-view.ts";
import { formatMs } from "@/lib/reports/format.ts";
import { excerptOf, replyTiming } from "@/lib/reports/reader-view.ts";
import type { ReportTurn } from "@/lib/reports/sweep-types.ts";
import { cn } from "@/lib/utils";

/** A stretch of thinking or narration: closed it shows the start, open it shows all of it. */
function Words({ step, title }: { step: SageStep; title: string }) {
  const named =
    step.durationMs === null ? title : `${title}, ${formatMs(step.durationMs)}`;
  const { text } = step;
  return (
    <Folded
      contentClassName="gap-0 pt-1 pl-6"
      summary={
        <>
          <span className="flex-none">{named}</span>
          {text === undefined || text.length === 0 ? null : (
            <span className="text-muted-foreground min-w-0 truncate font-normal">
              “{excerptOf(text)}”
            </span>
          )}
        </>
      }
    >
      {text === undefined || text.length === 0 ? (
        <p className="text-muted-foreground italic">The text was not saved.</p>
      ) : (
        <p className="whitespace-pre-wrap">{text}</p>
      )}
    </Folded>
  );
}

function ToolStep({ step }: { step: SageStep }) {
  const { tool } = step;
  if (tool === undefined) {
    return null;
  }
  const failed = tool.outcome !== "completed";
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="bg-row-hover rounded-lg px-3 py-2 font-mono text-sm break-words">
        {tool.name}
        {tool.args.length > 0 ? ` { ${tool.args} }` : ""}
        {step.durationMs === null ? null : (
          <span className="text-muted-foreground ml-2">
            {formatMs(step.durationMs)}
          </span>
        )}
      </div>
      {tool.result.length > 0 ? (
        <div className="break-words">{tool.result}</div>
      ) : null}
      {failed ? (
        <Chip className="self-start" tone="warn">
          The call ended: {tool.outcome}
        </Chip>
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
        <span className="flex h-8 items-center font-semibold">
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
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">What Sage did</h3>
        {timing.length > 0 ? (
          <span className="text-muted-foreground text-sm tabular-nums">
            {timing}
          </span>
        ) : null}
      </div>
      <div className="border-line flex flex-col gap-3 rounded-sm border p-4">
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
                  "grid gap-x-2 pb-3 last:pb-0",
                  timed
                    ? "grid-cols-[56px_12px_minmax(0,1fr)]"
                    : "grid-cols-[12px_minmax(0,1fr)]"
                )}
                // biome-ignore lint/suspicious/noArrayIndexKey: the steps come in order and never reorder
                key={`${step.kind}-${index}`}
              >
                {timed ? (
                  <span className="text-muted-foreground flex h-8 items-center tabular-nums">
                    {step.atMs === null ? "" : formatMs(step.atMs)}
                  </span>
                ) : null}
                <span aria-hidden="true" className="flex h-8 items-center">
                  <span
                    className={cn(
                      "size-2 rounded-full",
                      step.tool !== undefined &&
                        step.tool.outcome !== "completed"
                        ? "bg-foreground"
                        : "bg-muted-foreground/50"
                    )}
                  />
                </span>
                <StepBody step={step} />
              </li>
            ))}
          </ol>
        )}
        {saved && details !== undefined ? (
          <StepsSection timeline={details.timeline} />
        ) : null}
      </div>
    </section>
  );
}
