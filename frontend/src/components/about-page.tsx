import { type ReactNode, useCallback, useId, useMemo, useState } from "react";
import { toast } from "sonner";

import type { TopicDetail, TopicLine } from "@/bridge";
import { useMemories } from "@/components/memories-provider";
import {
  AddLineForm,
  HiddenLines,
  LineMeta,
  LineQuote,
  LinesSection,
  NotesSection,
  SectionHeading,
  useSaveChange,
} from "@/components/topic-page";
import { Button } from "@/components/ui/button";
import {
  aboutHeadings,
  addSuggestionPayload,
  dismissSuggestionPayload,
  groupAboutLines,
  suggestedEmptyText,
  suggestionsToggleLabel,
  toasts,
  visibleSuggestions,
} from "@/lib/about-lines";
import { lineLabel } from "@/lib/topic-lines";

/** The About you page as `PageBody` draws it. */
export function renderAboutPage(detail: TopicDetail): ReactNode {
  return <AboutPage detail={detail} key={detail.id} />;
}

/**
 * What Chat knows about you, the sentences Dream suggests, a way to write a
 * line, the lines you dismissed, and your notes. Chat reads only the first
 * list and your notes.
 */
export function AboutPage({ detail }: { detail: TopicDetail }) {
  const groups = useMemo(() => groupAboutLines(detail.lines), [detail.lines]);
  return (
    <div className="flex flex-col gap-8">
      <LinesSection detail={detail} lines={groups.known} mode="about" />
      <SuggestionsSection suggested={groups.suggested} />
      <AddLineForm detail={detail} />
      {groups.dismissed.length > 0 ? (
        <HiddenLines
          lines={groups.dismissed}
          title={aboutHeadings.dismissed}
          topicId={detail.id}
        />
      ) : null}
      <NotesSection detail={detail} />
    </div>
  );
}

function SuggestionsSection({ suggested }: { suggested: TopicLine[] }) {
  const headingId = useId();
  const [expanded, setExpanded] = useState(false);
  const { canExpand, folded, shown } = visibleSuggestions(suggested, expanded);
  const toggle = useCallback(() => {
    setExpanded((current) => !current);
  }, []);
  return (
    <section className="flex flex-col gap-2">
      <SectionHeading id={headingId}>{aboutHeadings.suggested}</SectionHeading>
      {suggested.length === 0 ? (
        <p className="text-muted-foreground px-3 text-sm">
          {suggestedEmptyText}
        </p>
      ) : (
        <ul aria-labelledby={headingId} className="flex flex-col gap-1">
          {shown.map((line) => (
            <SuggestionRow key={line.id} line={line} />
          ))}
        </ul>
      )}
      {canExpand ? (
        <div className="px-3">
          <Button
            aria-expanded={expanded}
            onClick={toggle}
            size="xs"
            type="button"
            variant="ghost"
          >
            {suggestionsToggleLabel(folded, expanded)}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function SuggestionRow({ line }: { line: TopicLine }) {
  const {
    state: { busy },
  } = useMemories();
  const saveChange = useSaveChange();
  const handleAdd = useCallback(() => {
    saveChange(addSuggestionPayload(line.id), "Could not add this line.")
      .then((saved) => {
        if (saved) {
          toast(toasts.added);
        }
      })
      .catch(() => undefined);
  }, [line.id, saveChange]);
  const handleDismiss = useCallback(() => {
    saveChange(
      dismissSuggestionPayload(line.id),
      "Could not dismiss this line."
    )
      .then((saved) => {
        if (saved) {
          toast(toasts.dismissed);
        }
      })
      .catch(() => undefined);
  }, [line.id, saveChange]);
  const label = lineLabel(line.text);
  return (
    <li className="flex flex-col gap-1.5 rounded-xl px-3 py-2.5">
      <div className="flex items-start justify-between gap-3">
        <LineQuote text={line.text} />
        <div className="flex shrink-0 items-center gap-1">
          <Button
            aria-label={`Add “${label}”`}
            disabled={busy}
            onClick={handleAdd}
            size="xs"
            type="button"
            variant="secondary"
          >
            Add
          </Button>
          <Button
            aria-label={`Dismiss “${label}”`}
            disabled={busy}
            onClick={handleDismiss}
            size="xs"
            type="button"
            variant="ghost"
          >
            Dismiss
          </Button>
        </div>
      </div>
      <LineMeta line={line} />
    </li>
  );
}
