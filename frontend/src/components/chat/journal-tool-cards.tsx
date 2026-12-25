"use client";

import type { EveToolPart } from "eve/client";
import { Fragment, type ReactNode, useCallback } from "react";

import { Tool, ToolContent, ToolHeader } from "@/components/ai-elements/tool";
import { ASSISTANT_CARD_MARGIN } from "@/components/chat/transcript-column";
import { useJournalActions } from "@/components/journal-context";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import {
  type JournalToolEntry,
  journalEntryOutput,
  journalSearchHits,
  journalSearchQuery,
  journalSearchRange,
  journalSearchRangeText,
  searchLabel,
} from "@/lib/chat/journal-tool-output";
import { readCount } from "@/lib/chat/tool-group-title";
import {
  readEntryToolName,
  searchJournalToolName,
  toolErrorText,
  toolPartFailed,
  toolPartRunning,
} from "@/lib/chat/tool-part";
import { formatEntryDate, formatShortEntryDate } from "@/lib/format-date";
import { cn } from "@/lib/utils";

export const toolHeaderClassName = "h-8 w-full justify-start";

// A card opens its entry in the Journal tab.
function useOpenEntry(id: number) {
  const { select } = useJournalActions();
  return useCallback(async () => {
    await select(id);
  }, [id, select]);
}

function entriesLabel(count: number): string {
  return count === 1 ? "1 entry" : `${count} entries`;
}

export interface ListRow {
  key: string;
  node: ReactNode;
}

// The open card: rows in a rounded box, as in a list in Journal.
export function JournalToolList({ rows }: { rows: ListRow[] }) {
  return (
    <ToolContent
      className={cn(
        "text-muted-foreground border-0 bg-transparent p-0",
        ASSISTANT_CARD_MARGIN
      )}
    >
      <div className="border-input bg-surface overflow-hidden rounded-xl border">
        {rows.map((row, index) => (
          <Fragment key={row.key}>
            {index > 0 ? <Separator /> : null}
            {row.node}
          </Fragment>
        ))}
      </div>
    </ToolContent>
  );
}

// A line of the card that is not an entry, so it is muted and not a button.
export function JournalToolNote({ children }: { children: ReactNode }) {
  return (
    <p className="text-muted-foreground flex min-h-9 items-center px-4 py-2 text-sm">
      {children}
    </p>
  );
}

// A dated search's card starts with the days it covered.
export function searchRangeRows(text: string | null): ListRow[] {
  if (text === null) {
    return [];
  }
  return [
    {
      key: "range",
      node: (
        <JournalToolNote>
          <span className="min-w-0 truncate">{text}</span>
        </JournalToolNote>
      ),
    },
  ];
}

function JournalEntryRow({ date, id, title }: JournalToolEntry) {
  const openEntry = useOpenEntry(id);
  const name = title.trim() || "Untitled";

  return (
    <Button
      aria-label={`Open journal entry: ${name}, ${formatEntryDate(date)}`}
      className="h-9 w-full justify-between gap-3 rounded-none px-4 text-left text-sm"
      data-entry-id={id}
      onClick={openEntry}
      type="button"
      variant="ghost"
    >
      <span className="min-w-0 truncate">{name}</span>
      <time className="text-muted-foreground shrink-0" dateTime={date}>
        {formatShortEntryDate(date)}
      </time>
    </Button>
  );
}

function entryRows(entries: JournalToolEntry[]): ListRow[] {
  return entries.map((entry) => ({
    key: `entry-${entry.id}`,
    node: <JournalEntryRow {...entry} />,
  }));
}

// A step that has not finished has nothing to open yet, so it is a shimmering
// label with no chevron. A step you stopped is the same label, still, with
// its "Stopped" badge.
export function JournalRunningRow({
  label,
  state,
  toolName,
}: {
  label: string;
  state: EveToolPart["state"];
  toolName: string;
}) {
  return (
    <Tool data-tool-name={toolName} data-tool-state={state}>
      <ToolHeader
        className={cn(toolHeaderClassName, "cursor-default")}
        disabled
        showChevron={false}
        state={state}
        title={label}
        toolName={toolName}
      />
    </Tool>
  );
}

export function JournalFailedRow({
  messages,
  state,
  title,
  toolName,
}: {
  messages: string[];
  state: EveToolPart["state"];
  title: string;
  toolName: string;
}) {
  return (
    <Tool data-tool-name={toolName} data-tool-state={state}>
      <ToolHeader
        className={toolHeaderClassName}
        isError
        state={state}
        title={title}
        toolName={toolName}
      />
      <JournalToolList
        rows={messages.map((message) => ({
          key: message,
          node: <JournalToolNote>{message}</JournalToolNote>,
        }))}
      />
    </Tool>
  );
}

/**
 * One `search_journal` call. Its label says what was searched for, and its
 * card lists the entries found. Null when the result is not one this card
 * knows, so the caller can show the raw call instead. It is a function and not
 * a component for that reason.
 */
export function renderJournalSearchCard(part: EveToolPart): ReactNode | null {
  if (toolPartRunning(part)) {
    return (
      <JournalRunningRow
        label={searchLabel("journal", journalSearchQuery(part.input), true)}
        state={part.state}
        toolName={searchJournalToolName}
      />
    );
  }
  if (toolPartFailed(part)) {
    return (
      <JournalFailedRow
        messages={[toolErrorText(part) ?? "The search did not finish."]}
        state={part.state}
        title="Journal search failed"
        toolName={searchJournalToolName}
      />
    );
  }
  if (part.state !== "completed") {
    return null;
  }
  const hits = journalSearchHits(part.output);
  if (hits === null) {
    return null;
  }

  const rows = searchRangeRows(
    journalSearchRangeText(journalSearchRange(part.output))
  );
  if (hits.length === 0) {
    rows.push({
      key: "empty",
      node: <JournalToolNote>No matching entries</JournalToolNote>,
    });
  } else {
    rows.push(...entryRows(hits));
  }

  return (
    <Tool data-tool-name={searchJournalToolName} data-tool-state={part.state}>
      <ToolHeader
        className={toolHeaderClassName}
        state={part.state}
        title={searchLabel("journal", journalSearchQuery(part.input))}
        toolName={searchJournalToolName}
      />
      <JournalToolList rows={rows} />
    </Tool>
  );
}

/**
 * Reads of journal entries that came one after the other, as one row. An entry
 * read twice shows once.
 */
export function JournalReadToolCard({ parts }: { parts: EveToolPart[] }) {
  if (parts.some(toolPartRunning)) {
    return (
      <JournalRunningRow
        label={`Reading ${entriesLabel(readCount(parts))}…`}
        state="running"
        toolName={readEntryToolName}
      />
    );
  }

  const entries = new Map<number, JournalToolEntry>();
  const errors = new Set<string>();
  let failed = 0;
  for (const part of parts) {
    // Stop ended the read before it came back. That is not a failure.
    if (part.state === "cancelled") {
      continue;
    }
    const entry =
      !toolPartFailed(part) && part.state === "completed"
        ? journalEntryOutput(part.output)
        : null;
    if (entry === null) {
      failed += 1;
      errors.add(toolErrorText(part) ?? "The entry could not be read.");
    } else if (!entries.has(entry.id)) {
      entries.set(entry.id, entry);
    }
  }

  if (entries.size === 0 && failed === 0) {
    return (
      <JournalRunningRow
        label={`Reading ${entriesLabel(readCount(parts))}`}
        state="cancelled"
        toolName={readEntryToolName}
      />
    );
  }
  if (entries.size === 0) {
    return (
      <JournalFailedRow
        messages={[...errors]}
        state="failed"
        title={
          failed === 1
            ? "Could not read that entry"
            : `Could not read ${entriesLabel(failed)}`
        }
        toolName={readEntryToolName}
      />
    );
  }

  const rows = entryRows([...entries.values()]);
  if (failed > 0) {
    rows.push({
      key: "failed",
      node: (
        <JournalToolNote>Could not read {entriesLabel(failed)}</JournalToolNote>
      ),
    });
  }
  return (
    <Tool data-tool-name={readEntryToolName} data-tool-state="completed">
      <ToolHeader
        className={toolHeaderClassName}
        state="completed"
        title={`Read ${entriesLabel(entries.size)}`}
        toolName={readEntryToolName}
      />
      <JournalToolList rows={rows} />
    </Tool>
  );
}
