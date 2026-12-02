import { Chip } from "@/components/chip";
import { Folded } from "@/components/folded";
import { DetailField, EmptyValue } from "@/components/judge-detail";
import {
  promptTextOf,
  timelineRowOf,
  toolNamesOf,
} from "@/lib/reports/details-view.ts";
import { formatMs, formatUsd } from "@/lib/reports/format.ts";
import type { JudgeCall, TimelineEntry } from "@/lib/reports/sweep-types.ts";

const notSaved = "The text was not saved.";
const noneSaved = "None was saved for this reply.";

/** The events of a reply as a list, with the time from the turn's first event: model ids, retries, token counts, and tools. */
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

/** The judge and simulated-user calls about one item or turn, folded away, each with its thinking and prompt. */
export function JudgeSection({
  calls,
  empty = "No judge call is recorded here.",
  promptParts,
  summary = "Judge",
}: {
  calls: JudgeCall[];
  empty?: string;
  promptParts: Record<string, string>;
  summary?: string;
}) {
  return (
    <Folded summary={summary}>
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

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <div className="text-faint text-xs">{label}</div>
      <div className="text-[13px] font-semibold break-words tabular-nums">
        {value}
      </div>
    </div>
  );
}

/**
 * One judge or simulated-user call: the model, the time, the tokens, and the
 * cost, then the call's thinking and its prompt, folded away.
 */
export function JudgeCallView({
  call,
  promptParts,
}: {
  call: JudgeCall;
  promptParts: Record<string, string>;
}) {
  const onPlan = onClaudePlan(call.model);
  return (
    <div className="border-border flex flex-col gap-3 border-b border-dashed pb-4 text-[13px] last:border-b-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs font-medium break-all">
          {call.label}
        </span>
        {call.cached ? <Chip>From cache</Chip> : null}
        {call.error === undefined ? null : <Chip tone="fail">No answer</Chip>}
      </div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-2.5">
        <Fact label="Model" value={call.model} />
        <Fact label="Time" value={formatMs(call.durationMs)} />
        <Fact
          label="Tokens"
          value={
            call.usage === undefined
              ? "—"
              : `${call.usage.inputTokens.toLocaleString("en-US")} in, ${call.usage.outputTokens.toLocaleString("en-US")} out`
          }
        />
        <Fact
          label={onPlan ? "Cost at API prices" : "Cost"}
          value={formatUsd(call.costUsd)}
        />
      </div>
      {call.error === undefined ? null : (
        <p className="text-fail-strong">Error: {call.error}</p>
      )}
      <DetailField label="Judge's thinking">
        {call.thinking === undefined || call.thinking.length === 0 ? (
          <EmptyValue>{thinkingNoteOf(call)}</EmptyValue>
        ) : (
          <p className="whitespace-pre-wrap">{call.thinking}</p>
        )}
      </DetailField>
      {call.rawText === undefined ? null : (
        <DetailField label="Raw answer">
          <Mono>{call.rawText.length > 0 ? call.rawText : "(empty)"}</Mono>
        </DetailField>
      )}
      <Folded summary="The prompt">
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

/** Why a call has no thinking. A grade from the cache may predate the thinking column. */
function thinkingNoteOf(call: JudgeCall): string {
  return call.cached
    ? "This grade came from the cache, from before thinking was saved."
    : "No thinking was saved for this call.";
}
