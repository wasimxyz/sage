import { ChevronsRightIcon, EllipsisIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import type { TopicDetail, TopicSummary } from "@/bridge";
import { onTitlebarPointerDown } from "@/components/app-titlebar";
import { Hint } from "@/components/hint";
import { useMemories } from "@/components/memories-provider";
import { PanelIconButton } from "@/components/panel-icon-button";
import {
  MergeTopicDialog,
  OtherNamesDialog,
  RemoveTopicDialog,
  RenameTopicDialog,
} from "@/components/topic-dialogs";
import { PageBody } from "@/components/topic-page";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useCalendarDay } from "@/hooks/use-calendar-day";
import { parseCalendarDate } from "@/lib/format-date";
import {
  findTopic,
  lastMentionedLabel,
  mentionCountLabel,
  topicKindLabel,
} from "@/lib/group-topics";
import { pageColumnClass } from "@/lib/page-column";
import { removeActionLabel } from "@/lib/topic-actions";
import { pinPayload, showTopicPayload } from "@/lib/topic-edits";
import { topicErrorMessage } from "@/lib/topic-errors";
import { cn } from "@/lib/utils";

type TopicDialogName = "merge" | "other-names" | "remove" | "rename";

/** The pane beside the list: one topic's page. */
export function TopicPane() {
  const {
    state: { detail, detailFailed, topicId, topics },
  } = useMemories();
  const summary = findTopic(topics, topicId);
  const name = detail?.name ?? summary?.name ?? "Topic";
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PaneCloseBar />
      <section aria-label={name} className="flex min-h-0 flex-1 flex-col">
        <PaneHeader detail={detail} name={name} summary={summary} />
        <ScrollArea className="min-h-0 flex-1">
          <div className={cn(pageColumnClass, "flex flex-col gap-6 pt-2 pb-4")}>
            <PaneMeta detail={detail} summary={summary} />
            <PageBody detail={detail} failed={detailFailed} label="topic" />
          </div>
        </ScrollArea>
      </section>
    </div>
  );
}

function PaneCloseBar() {
  const {
    actions: { closeTopic },
  } = useMemories();
  return (
    <div
      className="flex h-(--titlebar-height) shrink-0 items-center gap-2 px-6"
      data-slot="window-drag"
      onPointerDown={onTitlebarPointerDown}
    >
      <Hint label="Close">
        <PanelIconButton
          aria-label="Close topic"
          onClick={closeTopic}
          type="button"
        >
          <ChevronsRightIcon className="size-4.5" />
        </PanelIconButton>
      </Hint>
    </div>
  );
}

function PaneHeader({
  detail,
  name,
  summary,
}: {
  detail: TopicDetail | null;
  name: string;
  summary: TopicSummary | null;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  // The pane opens with its title focused, so a keyboard user lands in it and
  // a screen reader reads which topic it is.
  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div className="shrink-0">
      <div
        className={cn(
          pageColumnClass,
          "flex min-h-8 items-center justify-between gap-2 pb-1"
        )}
      >
        <h2
          className="min-w-0 truncate rounded-sm text-base font-medium outline-none"
          ref={headingRef}
          tabIndex={-1}
        >
          {name}
        </h2>
        {detail === null ? null : (
          <PaneActions detail={detail} summary={summary} />
        )}
      </div>
    </div>
  );
}

function PaneActions({
  detail,
  summary,
}: {
  detail: TopicDetail;
  summary: TopicSummary | null;
}) {
  const {
    actions: { save },
    state: { busy },
  } = useMemories();
  const [dialog, setDialog] = useState<TopicDialogName | null>(null);
  const closeDialog = useCallback(() => {
    setDialog(null);
  }, []);
  const origin = detail.origin ?? summary?.origin ?? "dream";
  const handleTogglePin = useCallback(() => {
    save(pinPayload(detail.id, !detail.pinned)).catch((caught: unknown) => {
      toast.error(topicErrorMessage(caught, "Could not change this topic."));
    });
  }, [detail.id, detail.pinned, save]);
  const handleShow = useCallback(() => {
    save(showTopicPayload(detail.id)).catch((caught: unknown) => {
      toast.error(topicErrorMessage(caught, "Could not show this topic."));
    });
  }, [detail.id, save]);
  const openRename = useCallback(() => {
    setDialog("rename");
  }, []);
  const openOtherNames = useCallback(() => {
    setDialog("other-names");
  }, []);
  const openMerge = useCallback(() => {
    setDialog("merge");
  }, []);
  const openRemove = useCallback(() => {
    setDialog("remove");
  }, []);
  return (
    <div className="flex shrink-0 items-center gap-1">
      {detail.hidden ? (
        <Button
          disabled={busy}
          onClick={handleShow}
          size="sm"
          type="button"
          variant="secondary"
        >
          Show topic
        </Button>
      ) : (
        <Hint
          label={
            detail.pinned
              ? "Let mentions decide if this topic has a page"
              : "Keep a page, even with few mentions"
          }
        >
          <Button
            aria-pressed={detail.pinned}
            disabled={busy}
            onClick={handleTogglePin}
            size="sm"
            type="button"
            variant="secondary"
          >
            {detail.pinned ? "Unpin" : "Pin"}
          </Button>
        </Hint>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label="Topic actions"
              disabled={busy}
              size="icon-sm"
              type="button"
              variant="ghost"
            />
          }
        >
          <EllipsisIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          <DropdownMenuItem onClick={openRename}>Rename</DropdownMenuItem>
          <DropdownMenuItem onClick={openOtherNames}>
            Other names
          </DropdownMenuItem>
          <DropdownMenuItem onClick={openMerge}>Merge with…</DropdownMenuItem>
          {detail.hidden ? null : (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={openRemove} variant="destructive">
                {removeActionLabel(origin)}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <PaneDialog
        detail={detail}
        dialog={dialog}
        onClose={closeDialog}
        origin={origin}
      />
    </div>
  );
}

function PaneDialog({
  detail,
  dialog,
  onClose,
  origin,
}: {
  detail: TopicDetail;
  dialog: TopicDialogName | null;
  onClose: () => void;
  origin: TopicSummary["origin"];
}) {
  if (dialog === "rename") {
    return <RenameTopicDialog onClose={onClose} topic={detail} />;
  }
  if (dialog === "other-names") {
    return <OtherNamesDialog onClose={onClose} topic={detail} />;
  }
  if (dialog === "merge") {
    return <MergeTopicDialog onClose={onClose} topic={detail} />;
  }
  if (dialog === "remove") {
    return (
      <RemoveTopicDialog
        onClose={onClose}
        topic={{ id: detail.id, name: detail.name, origin }}
      />
    );
  }
  return null;
}

/** The kind, the mentions, and the other names, under the title. */
function PaneMeta({
  detail,
  summary,
}: {
  detail: TopicDetail | null;
  summary: TopicSummary | null;
}) {
  const today = useCalendarDay();
  const kind = detail?.kind ?? summary?.kind ?? null;
  if (kind === null) {
    return null;
  }
  const now = parseCalendarDate(today) ?? new Date();
  const parts = [topicKindLabel(kind)];
  if (summary !== null) {
    parts.push(mentionCountLabel(summary.sourceCount));
    const mentioned = lastMentionedLabel(summary.lastMentionedOn, now);
    if (mentioned.length > 0) {
      parts.push(mentioned);
    }
  }
  const otherNames = detail?.otherNames ?? summary?.otherNames ?? [];
  return (
    <div className="flex flex-col gap-1 px-3">
      <p className="text-muted-foreground text-sm">{parts.join(" · ")}</p>
      {otherNames.length > 0 ? (
        <p className="text-muted-foreground text-sm">
          Also called {otherNames.join(", ")}
        </p>
      ) : null}
      {detail?.hidden ? (
        <p className="text-muted-foreground text-sm">
          This topic is hidden. Dream will not make it again.
        </p>
      ) : null}
    </div>
  );
}
