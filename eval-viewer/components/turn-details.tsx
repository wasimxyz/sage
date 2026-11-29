import { Folded } from "@/components/folded";
import { DetailField, EmptyValue } from "@/components/judge-detail";
import { Badge } from "@/components/ui/badge";
import {
  promptTextOf,
  type TurnDetailsView,
  thinkingPartsOf,
  timelineRowOf,
  toolNamesOf,
} from "@/lib/reports/details-view.ts";
import { formatMs, formatUsd } from "@/lib/reports/format.ts";
import type {
  JudgeCall,
  TimelineEntry,
  TurnPart,
} from "@/lib/reports/sweep-types.ts";

const notSaved = "The text was not saved.";
const noneSaved = "None was saved for this reply.";

/**
 * A turn's folded sections. A Sage reply gets Thinking, Steps, and Judge. A
 * person's turn gets only the Judge section, for the simulated user's calls.
 */
export function TurnDetails({
  details,
  isPerson,
}: {
  details: TurnDetailsView;
  isPerson: boolean;
}) {
  if (isPerson) {
    return details.calls.length === 0 ? null : (
      <JudgeSection calls={details.calls} promptParts={details.promptParts} />
    );
  }
  return (
    <>
      <ThinkingSection parts={details.parts} />
      <StepsSection timeline={details.timeline} />
      <JudgeSection
        calls={details.calls}
        empty="No judge call is recorded for this reply."
        promptParts={details.promptParts}
      />
    </>
  );
}

/** The reasoning and narration of a reply, with each part's words. */
export function ThinkingSection({ parts }: { parts: TurnPart[] }) {
  const shown = thinkingPartsOf(parts);
  return (
    <Folded summary="Thinking">
      {shown.length === 0 ? (
        <EmptyValue>{noneSaved}</EmptyValue>
      ) : (
        shown.map((part) => (
          <DetailField
            key={part.partId}
            label={part.kind === "reasoning" ? "Reasoning" : "Narration"}
          >
            {part.text === null ? (
              <EmptyValue>{notSaved}</EmptyValue>
            ) : (
              <p className="text-sm whitespace-pre-wrap">{part.text}</p>
            )}
          </DetailField>
        ))
      )}
    </Folded>
  );
}

/** The timeline of a reply as a list, with the time from the turn's first event. */
export function StepsSection({ timeline }: { timeline: TimelineEntry[] }) {
  const names = toolNamesOf(timeline);
  return (
    <Folded summary="Steps">
      {timeline.length === 0 ? (
        <EmptyValue>{noneSaved}</EmptyValue>
      ) : (
        <ol className="flex flex-col gap-1 text-xs">
          {timeline.map((entry, index) => {
            const row = timelineRowOf(entry, names);
            return (
              <li
                className="flex gap-3"
                // biome-ignore lint/suspicious/noArrayIndexKey: the timeline is in order and never reorders
                key={`${entry.type}-${index}`}
              >
                <span className="text-muted-foreground w-16 shrink-0 text-right font-mono tabular-nums">
                  {row.time}
                </span>
                <span>{row.line}</span>
              </li>
            );
          })}
        </ol>
      )}
    </Folded>
  );
}

/** The judge and simulated-user calls about one item or turn, with each call's thinking and prompt. */
export function JudgeSection({
  calls,
  empty = "No judge call is recorded here.",
  promptParts,
}: {
  calls: JudgeCall[];
  empty?: string;
  promptParts: Record<string, string>;
}) {
  return (
    <Folded summary="Judge">
      {calls.length === 0 ? (
        <EmptyValue>{empty}</EmptyValue>
      ) : (
        calls.map((call) => (
          <JudgeCallView
            call={call}
            key={call.callId}
            promptParts={promptParts}
          />
        ))
      )}
    </Folded>
  );
}

function JudgeCallView({
  call,
  promptParts,
}: {
  call: JudgeCall;
  promptParts: Record<string, string>;
}) {
  return (
    <div className="flex flex-col gap-3 border-b border-dashed pb-3 last:border-b-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs font-medium">{call.label}</span>
        {call.cached ? <Badge variant="outline">from cache</Badge> : null}
        {call.error === undefined ? null : (
          <Badge variant="destructive">no answer</Badge>
        )}
      </div>
      <p className="text-muted-foreground text-xs">{callFactsOf(call)}</p>
      {call.error === undefined ? null : (
        <p className="text-fail text-sm">Error: {call.error}</p>
      )}
      <DetailField label="Judge's thinking">
        {call.thinking === undefined || call.thinking.length === 0 ? (
          <EmptyValue>{thinkingNoteOf(call)}</EmptyValue>
        ) : (
          <p className="text-sm whitespace-pre-wrap">{call.thinking}</p>
        )}
      </DetailField>
      {call.rawText === undefined ? null : (
        <DetailField label="Raw answer">
          <Mono>{call.rawText.length > 0 ? call.rawText : "(empty)"}</Mono>
        </DetailField>
      )}
      <Folded summary="Prompt">
        <Folded summary="System prompt">
          <PromptText hash={call.system} promptParts={promptParts} />
        </Folded>
        {call.parts.map((hash, index) => (
          <Folded
            // biome-ignore lint/suspicious/noArrayIndexKey: a prompt keeps its parts in the order they were sent
            key={`${hash}-${index}`}
            summary={`Prompt part ${index + 1}`}
          >
            <PromptText hash={hash} promptParts={promptParts} />
          </Folded>
        ))}
      </Folded>
    </div>
  );
}

function PromptText({
  hash,
  promptParts,
}: {
  hash: string;
  promptParts: Record<string, string>;
}) {
  const text = promptTextOf(hash, promptParts);
  return text === null ? (
    <EmptyValue>{notSaved}</EmptyValue>
  ) : (
    <Mono>{text}</Mono>
  );
}

/** A block of text kept as written, in mono, and scrolled when it is long. */
function Mono({ children }: { children: string }) {
  return (
    <pre className="bg-muted max-h-64 overflow-auto rounded-md p-2 font-mono text-xs break-words whitespace-pre-wrap">
      {children}
    </pre>
  );
}

/**
 * A Claude plan call's model is a Claude model name such as
 * `claude-sonnet-5-5`. An AI Gateway id always names its provider first
 * (`deepseek/deepseek-v4.1-flash`).
 */
function onClaudePlan(model: string): boolean {
  return model.startsWith("claude-") && !model.includes("/");
}

/** The model, the time, the cost, and the tokens of one call, on one line. */
function callFactsOf(call: JudgeCall): string {
  const facts = [call.model, formatMs(call.durationMs)];
  if (call.costUsd !== null) {
    facts.push(
      onClaudePlan(call.model)
        ? `${formatUsd(call.costUsd)} at API prices`
        : formatUsd(call.costUsd)
    );
  }
  if (call.usage !== undefined) {
    facts.push(
      `${call.usage.inputTokens} in, ${call.usage.outputTokens} out tokens`
    );
  }
  return facts.join(" · ");
}

/** Why a call has no thinking. A grade from the cache may predate the thinking column. */
function thinkingNoteOf(call: JudgeCall): string {
  return call.cached
    ? "This grade came from the cache, from before thinking was saved."
    : "No thinking was saved for this call.";
}
