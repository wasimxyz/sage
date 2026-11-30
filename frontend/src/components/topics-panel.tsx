import { BookmarkIcon } from "lucide-react";
import { type ReactNode, useCallback, useMemo } from "react";
import { toast } from "sonner";

import type { TopicSaveInput, TopicSummary } from "@/bridge";
import { useMemories } from "@/components/memories-provider";
import { Disclosure } from "@/components/memory-disclosure";
import { AddTopicButton } from "@/components/topic-dialogs";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { useCalendarDay } from "@/hooks/use-calendar-day";
import { parseCalendarDate } from "@/lib/format-date";
import {
  groupTopics,
  lastMentionedLabel,
  mentionCountLabel,
  topicKindLabel,
} from "@/lib/group-topics";
import { pinPayload, showTopicPayload } from "@/lib/topic-edits";
import { topicErrorMessage } from "@/lib/topic-errors";
import { cn } from "@/lib/utils";

const skeletonRows = [0, 1, 2, 3, 4];

const rowButtonClass =
  "hover:bg-row-hover focus-visible:bg-row-hover focus-visible:ring-ring/50 active:bg-foreground/15 flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5 rounded-xl px-3 py-2.5 text-left transition-colors outline-none focus-visible:ring-2 active:duration-0";

export function TopicsPanel() {
  const {
    state: { loading, topics, truncated },
  } = useMemories();
  const groups = useMemo(() => groupTopics(topics), [topics]);
  const today = useCalendarDay();
  const now = useMemo(() => parseCalendarDate(today) ?? new Date(), [today]);
  if (loading && topics.length === 0) {
    return <TopicListSkeleton />;
  }
  if (topics.length === 0) {
    return <TopicsEmpty />;
  }
  return (
    <div className="flex flex-col gap-6">
      {groups.withPage.length > 0 ? (
        <ul aria-label="Topics with a page" className="flex flex-col gap-0.5">
          {groups.withPage.map((topic) => (
            <PageTopicRow key={topic.id} now={now} topic={topic} />
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground px-3 text-sm">
          No topic has a page yet. A topic gets one after 3 mentions, or when
          you keep it.
        </p>
      )}
      {groups.lessOften.length > 0 ? (
        <Disclosure
          count={groups.lessOften.length}
          title="Mentioned less often"
        >
          <ul
            aria-label="Topics mentioned less often"
            className="flex flex-col gap-0.5 pt-1"
          >
            {groups.lessOften.map((topic) => (
              <LessOftenTopicRow key={topic.id} now={now} topic={topic} />
            ))}
          </ul>
        </Disclosure>
      ) : null}
      {groups.hidden.length > 0 ? (
        <Disclosure count={groups.hidden.length} title="Hidden">
          <ul aria-label="Hidden topics" className="flex flex-col gap-0.5 pt-1">
            {groups.hidden.map((topic) => (
              <HiddenTopicRow key={topic.id} topic={topic} />
            ))}
          </ul>
        </Disclosure>
      ) : null}
      {truncated ? (
        <p className="text-muted-foreground px-3 text-sm">
          This list is cut short. It shows the topics mentioned most recently.
        </p>
      ) : null}
    </div>
  );
}

function TopicsEmpty() {
  return (
    <Empty className="min-h-64">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <BookmarkIcon />
        </EmptyMedia>
        <EmptyTitle>No topics</EmptyTitle>
        <EmptyDescription>
          Dream finds the people, places, pets, and projects you write about.
          Run Sage {">"} Dream, or add one.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <AddTopicButton size="default" />
      </EmptyContent>
    </Empty>
  );
}

function TopicListSkeleton() {
  return (
    <div role="status">
      <span className="sr-only">Loading topics</span>
      {skeletonRows.map((row) => (
        <div className="flex flex-col gap-2 rounded-xl px-3 py-2.5" key={row}>
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-4 w-64" />
        </div>
      ))}
    </div>
  );
}

function TopicRowBody({
  now,
  showFirstLine,
  topic,
}: {
  now: Date;
  showFirstLine: boolean;
  topic: TopicSummary;
}) {
  const mentioned = lastMentionedLabel(topic.lastMentionedOn, now);
  return (
    <>
      <span className="flex items-baseline justify-between gap-4">
        <span className="min-w-0 truncate text-sm font-medium">
          {topic.name}
        </span>
        {mentioned.length > 0 ? (
          <span className="text-muted-foreground shrink-0 text-xs">
            {mentioned}
          </span>
        ) : null}
      </span>
      <span className="text-muted-foreground truncate text-xs">
        {topicKindLabel(topic.kind)} · {mentionCountLabel(topic.sourceCount)}
      </span>
      {showFirstLine && topic.firstLine !== null ? (
        <span className="text-muted-foreground truncate text-sm">
          {topic.firstLine}
        </span>
      ) : null}
    </>
  );
}

function OpenTopicButton({
  children,
  topic,
}: {
  children: ReactNode;
  topic: TopicSummary;
}) {
  const {
    actions: { openTopic },
    state: { topicId },
  } = useMemories();
  const handleOpen = useCallback(() => {
    openTopic(topic.id);
  }, [openTopic, topic.id]);
  const selected = topic.id === topicId;
  return (
    <button
      aria-current={selected ? "true" : undefined}
      className={cn(
        rowButtonClass,
        selected && "bg-foreground/10 hover:bg-foreground/10"
      )}
      data-topic-row={topic.id}
      onClick={handleOpen}
      type="button"
    >
      {children}
    </button>
  );
}

function PageTopicRow({ now, topic }: { now: Date; topic: TopicSummary }) {
  return (
    <li className="flex">
      <OpenTopicButton topic={topic}>
        <TopicRowBody now={now} showFirstLine topic={topic} />
      </OpenTopicButton>
    </li>
  );
}

/** Runs a save from a list row, and shows a failure as a toast. */
function useRowSave(fallback: string) {
  const {
    actions: { save },
  } = useMemories();
  return useCallback(
    (input: TopicSaveInput) => {
      save(input).catch((caught: unknown) => {
        toast.error(topicErrorMessage(caught, fallback));
      });
    },
    [fallback, save]
  );
}

function LessOftenTopicRow({ now, topic }: { now: Date; topic: TopicSummary }) {
  const {
    state: { busy },
  } = useMemories();
  const run = useRowSave("Could not keep a page for this topic.");
  const handleKeep = useCallback(() => {
    run(pinPayload(topic.id, true));
  }, [run, topic.id]);
  return (
    <li className="flex items-center gap-2 pr-3">
      <OpenTopicButton topic={topic}>
        <TopicRowBody now={now} showFirstLine={false} topic={topic} />
      </OpenTopicButton>
      <Button
        aria-label={`Keep a page for ${topic.name}`}
        disabled={busy}
        onClick={handleKeep}
        size="sm"
        type="button"
        variant="secondary"
      >
        Keep a page
      </Button>
    </li>
  );
}

function HiddenTopicRow({ topic }: { topic: TopicSummary }) {
  const {
    state: { busy },
  } = useMemories();
  const run = useRowSave("Could not show this topic.");
  const handleShow = useCallback(() => {
    run(showTopicPayload(topic.id));
  }, [run, topic.id]);
  return (
    <li className="flex items-center justify-between gap-2 rounded-xl px-3 py-2">
      <span className="flex min-w-0 flex-col">
        <span className="text-muted-foreground truncate text-sm font-medium">
          {topic.name}
        </span>
        <span className="text-muted-foreground truncate text-xs">
          {topicKindLabel(topic.kind)}
        </span>
      </span>
      <Button
        aria-label={`Show ${topic.name}`}
        disabled={busy}
        onClick={handleShow}
        size="sm"
        type="button"
        variant="secondary"
      >
        Show
      </Button>
    </li>
  );
}
