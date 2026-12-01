import {
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useId,
  useMemo,
  useState,
} from "react";
import { toast } from "sonner";

import type {
  TopicDetail,
  TopicLine,
  TopicLineSource,
  TopicSaveInput,
} from "@/bridge";
import { useMemories, useReportUnsaved } from "@/components/memories-provider";
import { Disclosure } from "@/components/memory-disclosure";
import { ConfirmDialog } from "@/components/topic-dialogs";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import {
  aboutHeadings,
  knownEmptyText,
  removeKnownLine,
  toasts,
} from "@/lib/about-lines";
import { formatShortEntryDate } from "@/lib/format-date";
import { deleteLineConfirmation } from "@/lib/topic-actions";
import {
  addLinePayload,
  editLinePayload,
  hideLinePayload,
  lineProblem,
  maxLineBytes,
  noteIsTooLong,
  notePayload,
  showLinePayload,
} from "@/lib/topic-edits";
import { topicErrorMessage } from "@/lib/topic-errors";
import {
  goneSourceLabel,
  lineLabel,
  lineMeta,
  sourceHref,
  sourceTitle,
  sourceTypeLabel,
  splitLines,
  visibleSources,
} from "@/lib/topic-lines";

/**
 * Saves one change. A failure shows as a toast, and the answer says whether
 * the change went through, so the caller can close what it opened.
 */
export function useSaveChange() {
  const {
    actions: { save },
  } = useMemories();
  return useCallback(
    async (input: TopicSaveInput, fallback: string): Promise<boolean> => {
      try {
        await save(input);
        return true;
      } catch (caught) {
        toast.error(topicErrorMessage(caught, fallback));
        return false;
      }
    },
    [save]
  );
}

const skeletonRows = [0, 1, 2];

function renderTopicPage(detail: TopicDetail): ReactNode {
  return <TopicPage detail={detail} key={detail.id} />;
}

/**
 * The page on show: the page itself, a way to try again when it would not
 * open, or placeholders while it loads. `label` names it for the screen
 * reader, such as "topic" or "About you". `page` draws the page once it is
 * read, and defaults to a topic's page.
 */
export function PageBody({
  detail,
  failed,
  label,
  page = renderTopicPage,
}: {
  detail: TopicDetail | null;
  failed: boolean;
  label: string;
  page?: (detail: TopicDetail) => ReactNode;
}) {
  const {
    actions: { retryDetail },
  } = useMemories();
  if (detail !== null) {
    return page(detail);
  }
  if (failed) {
    return (
      <div className="flex flex-col items-start gap-2 px-3">
        <p className="text-muted-foreground text-sm">Could not open {label}.</p>
        <Button
          onClick={retryDetail}
          size="sm"
          type="button"
          variant="secondary"
        >
          Try again
        </Button>
      </div>
    );
  }
  return (
    <div role="status">
      <span className="sr-only">Loading {label}</span>
      {skeletonRows.map((row) => (
        <div className="flex flex-col gap-2 rounded-xl px-3 py-2.5" key={row}>
          <Skeleton className="h-4 w-64" />
          <Skeleton className="h-3 w-32" />
        </div>
      ))}
    </div>
  );
}

/**
 * What a topic's page holds: its lines, a way to add one, the lines you hid,
 * and your notes. About you has its own page, in `about-page.tsx`.
 */
export function TopicPage({ detail }: { detail: TopicDetail }) {
  const { hidden, visible } = useMemo(
    () => splitLines(detail.lines),
    [detail.lines]
  );
  return (
    <div className="flex flex-col gap-8">
      <LinesSection detail={detail} lines={visible} mode="topic" />
      {hidden.length > 0 ? (
        <HiddenLines lines={hidden} topicId={detail.id} />
      ) : null}
      <NotesSection detail={detail} />
    </div>
  );
}

export function SectionHeading({
  children,
  id,
}: {
  children: string;
  id: string;
}) {
  return (
    <h3 className="px-3 text-sm font-medium" id={id}>
      {children}
    </h3>
  );
}

export type PageMode = "about" | "topic";

/**
 * Removing a line. A line you wrote is deleted, after you confirm. Any other
 * line is hidden on a topic's page, and on About you it goes back to the
 * suggestions.
 */
function useLineRemoval(topicId: number, mode: PageMode) {
  const saveChange = useSaveChange();
  const [deleting, setDeleting] = useState<TopicLine | null>(null);
  const closeDelete = useCallback(() => {
    setDeleting(null);
  }, []);
  const handleRemove = useCallback(
    (line: TopicLine) => {
      if (line.origin === "user") {
        setDeleting(line);
        return;
      }
      if (mode === "about") {
        saveChange(removeKnownLine(line).payload, "Could not remove this line.")
          .then((saved) => {
            if (saved) {
              toast(toasts.unpinned);
            }
          })
          .catch(() => undefined);
        return;
      }
      saveChange(hideLinePayload(topicId, line.id), "Could not hide this line.")
        .then((saved) => {
          if (saved) {
            toast("Line hidden. Find it under Hidden lines.");
          }
        })
        .catch(() => undefined);
    },
    [mode, saveChange, topicId]
  );
  const handleConfirmDelete = useCallback(() => {
    if (deleting === null) {
      return;
    }
    saveChange(
      hideLinePayload(topicId, deleting.id),
      "Could not delete this line."
    )
      .then(closeDelete)
      .catch(() => undefined);
  }, [closeDelete, deleting, saveChange, topicId]);
  return { closeDelete, deleting, handleConfirmDelete, handleRemove };
}

/**
 * The lines a page shows, each with Edit and a way to remove it. On About you
 * these are the lines Chat reads.
 */
export function LinesSection({
  detail,
  lines,
  mode,
}: {
  detail: TopicDetail;
  lines: TopicLine[];
  mode: PageMode;
}) {
  const {
    state: { busy },
  } = useMemories();
  const headingId = useId();
  const [editingId, setEditingId] = useState<number | null>(null);
  const closeEdit = useCallback(() => {
    setEditingId(null);
  }, []);
  const { closeDelete, deleting, handleConfirmDelete, handleRemove } =
    useLineRemoval(detail.id, mode);
  const about = mode === "about";
  return (
    <section className="flex flex-col gap-2">
      <SectionHeading id={headingId}>
        {about ? aboutHeadings.known : "Lines"}
      </SectionHeading>
      {lines.length === 0 ? (
        <p className="text-muted-foreground px-3 text-sm">
          {about ? knownEmptyText : "No lines yet."}
        </p>
      ) : (
        <ul aria-labelledby={headingId} className="flex flex-col gap-1">
          {lines.map((line) => (
            <LineRow
              editing={line.id === editingId}
              key={line.id}
              line={line}
              onCancelEdit={closeEdit}
              onEdit={setEditingId}
              onRemove={handleRemove}
              removeLabel={about ? "Remove" : undefined}
              topicId={detail.id}
            />
          ))}
        </ul>
      )}
      {detail.truncated ? (
        <p className="text-muted-foreground px-3 text-sm">
          This page is cut short. It shows the newest lines.
        </p>
      ) : null}
      {about ? null : <AddLineForm detail={detail} />}
      {deleting === null ? null : (
        <ConfirmDialog
          busy={busy}
          confirmation={deleteLineConfirmation()}
          onClose={closeDelete}
          onConfirm={handleConfirmDelete}
        />
      )}
    </section>
  );
}

/** The label of a line's remove button: Delete for yours, Hide for Dream's. */
function removeLabelFor(line: TopicLine): string {
  return line.origin === "user" ? "Delete" : "Hide";
}

function LineRow({
  editing,
  line,
  onCancelEdit,
  onEdit,
  onRemove,
  removeLabel,
  topicId,
}: {
  editing: boolean;
  line: TopicLine;
  onCancelEdit: () => void;
  onEdit: (id: number) => void;
  onRemove: (line: TopicLine) => void;
  /** Replaces Delete and Hide, such as Remove on About you. */
  removeLabel?: string;
  topicId: number;
}) {
  const {
    state: { busy },
  } = useMemories();
  const handleEdit = useCallback(() => {
    onEdit(line.id);
  }, [line.id, onEdit]);
  const handleRemove = useCallback(() => {
    onRemove(line);
  }, [line, onRemove]);
  if (editing) {
    return (
      <li className="rounded-xl px-3 py-2.5">
        <LineEditForm line={line} onDone={onCancelEdit} topicId={topicId} />
      </li>
    );
  }
  const label = lineLabel(line.text);
  const remove = removeLabel ?? removeLabelFor(line);
  return (
    <li className="flex flex-col gap-1.5 rounded-xl px-3 py-2.5">
      <div className="flex items-start justify-between gap-3">
        <LineQuote text={line.text} />
        <div className="flex shrink-0 items-center gap-1">
          <Button
            aria-label={`Edit “${label}”`}
            disabled={busy}
            onClick={handleEdit}
            size="xs"
            type="button"
            variant="ghost"
          >
            Edit
          </Button>
          <Button
            aria-label={`${remove} “${label}”`}
            disabled={busy}
            onClick={handleRemove}
            size="xs"
            type="button"
            variant="ghost"
          >
            {remove}
          </Button>
        </div>
      </div>
      <LineMeta line={line} />
    </li>
  );
}

/**
 * A line, set as a quote. It is your own sentence, word for word, so it reads
 * as your words and not as something Sage wrote.
 */
export function LineQuote({ text }: { text: string }) {
  return (
    <blockquote className="border-border min-w-0 border-l-2 pl-3 text-sm">
      “{text}”
    </blockquote>
  );
}

export function LineMeta({ line }: { line: TopicLine }) {
  const meta = lineMeta(line);
  return (
    <>
      {meta.length > 0 ? (
        <p className="text-muted-foreground text-xs">{meta}</p>
      ) : null}
      {line.sources.length > 0 ? <LineSources line={line} /> : null}
    </>
  );
}

function LineSources({ line }: { line: TopicLine }) {
  const [expanded, setExpanded] = useState(false);
  const { canExpand, shown, unlisted } = visibleSources(line, expanded);
  const toggle = useCallback(() => {
    setExpanded((current) => !current);
  }, []);
  return (
    <div className="flex flex-col gap-1.5">
      <ul aria-label="Sources" className="flex flex-col gap-1.5">
        {shown.map((source) => (
          <SourceItem key={`${source.type}-${source.id}`} source={source} />
        ))}
      </ul>
      {expanded && unlisted > 0 ? (
        <p className="text-muted-foreground text-xs">
          And {unlisted} more, older than these.
        </p>
      ) : null}
      {canExpand ? (
        <div>
          <Button
            aria-expanded={expanded}
            onClick={toggle}
            size="xs"
            type="button"
            variant="ghost"
          >
            {expanded ? "Show fewer sources" : `Show all ${line.sourceCount}`}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function SourceItem({ source }: { source: TopicLineSource }) {
  const title = sourceTitle(source);
  const said = formatShortEntryDate(source.saidOn);
  return (
    <li className="text-xs">
      <span className="text-muted-foreground">
        {title.length > 0 ? (
          <>
            From {sourceTypeLabel(source.type)}{" "}
            <a
              className="text-foreground focus-visible:ring-ring/50 rounded-sm font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-2"
              href={sourceHref(source)}
            >
              {title}
            </a>
          </>
        ) : (
          <>From {goneSourceLabel(source.type)}</>
        )}
        {source.saidOn.length > 0 ? ` · ${said}` : null}
      </span>
    </li>
  );
}

function LineEditForm({
  line,
  onDone,
  topicId,
}: {
  line: TopicLine;
  onDone: () => void;
  topicId: number;
}) {
  const {
    state: { busy },
  } = useMemories();
  const saveChange = useSaveChange();
  const fieldId = useId();
  const [text, setText] = useState(line.text);
  const payload = editLinePayload(topicId, line, text);
  const tooLong = lineProblem(text) === "too-long";
  useReportUnsaved(`line-${line.id}`, text.trim() !== line.text.trim());
  const submit = useCallback(() => {
    if (payload === null || busy) {
      return;
    }
    saveChange(payload, "Could not save this line.")
      .then((saved) => {
        if (saved) {
          onDone();
        }
      })
      .catch(() => undefined);
  }, [busy, onDone, payload, saveChange]);
  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      submit();
    },
    [submit]
  );
  const handleChange = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) => {
      setText(event.target.value);
    },
    []
  );
  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.nativeEvent.isComposing) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (!busy) {
          onDone();
        }
        return;
      }
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        submit();
      }
    },
    [busy, onDone, submit]
  );
  return (
    <form className="flex flex-col gap-2" onSubmit={handleSubmit}>
      <Field
        data-disabled={busy ? true : undefined}
        data-invalid={tooLong ? true : undefined}
      >
        <FieldLabel className="sr-only" htmlFor={fieldId}>
          Edit line
        </FieldLabel>
        <Textarea
          aria-invalid={tooLong ? true : undefined}
          autoFocus
          disabled={busy}
          id={fieldId}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          rows={2}
          value={text}
        />
        {tooLong ? (
          <FieldError>
            Keep a line to {maxLineBytes} characters or fewer.
          </FieldError>
        ) : (
          <FieldDescription className="text-xs">
            Editing keeps this line. Dream will not change your wording.
          </FieldDescription>
        )}
      </Field>
      <div className="flex items-center gap-2">
        <Button disabled={busy || payload === null} size="sm" type="submit">
          {busy ? <Spinner data-icon="inline-start" /> : null}
          Save
        </Button>
        <Button
          disabled={busy}
          onClick={onDone}
          size="sm"
          type="button"
          variant="secondary"
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function AddLineForm({ detail }: { detail: TopicDetail }) {
  const {
    state: { busy },
  } = useMemories();
  const saveChange = useSaveChange();
  const fieldId = useId();
  const [text, setText] = useState("");
  const payload = addLinePayload(detail.id, text);
  const tooLong = lineProblem(text) === "too-long";
  useReportUnsaved(`add-line-${detail.id}`, text.trim().length > 0);
  const handleChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    setText(event.target.value);
  }, []);
  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (payload === null || busy) {
        return;
      }
      saveChange(payload, "Could not add this line.")
        .then((saved) => {
          if (saved) {
            setText("");
          }
        })
        .catch(() => undefined);
    },
    [busy, payload, saveChange]
  );
  return (
    <form className="px-3 pt-2" onSubmit={handleSubmit}>
      <Field
        data-disabled={busy ? true : undefined}
        data-invalid={tooLong ? true : undefined}
      >
        <FieldLabel htmlFor={fieldId}>Add a line</FieldLabel>
        <div className="flex items-center gap-2">
          <Input
            aria-invalid={tooLong ? true : undefined}
            autoComplete="off"
            className="min-w-0 flex-1"
            disabled={busy}
            id={fieldId}
            onChange={handleChange}
            placeholder={
              detail.id === 0
                ? "Something true about you"
                : `Something true about ${detail.name}`
            }
            value={text}
          />
          <Button disabled={busy || payload === null} type="submit">
            {busy ? <Spinner data-icon="inline-start" /> : null}
            Add line
          </Button>
        </div>
        {tooLong ? (
          <FieldError>
            Keep a line to {maxLineBytes} characters or fewer.
          </FieldError>
        ) : null}
      </Field>
    </form>
  );
}

export function HiddenLines({
  lines,
  title = "Hidden lines",
  topicId,
}: {
  lines: TopicLine[];
  title?: string;
  topicId: number;
}) {
  return (
    <Disclosure count={lines.length} title={title}>
      <ul aria-label={title} className="flex flex-col gap-1 pt-1">
        {lines.map((line) => (
          <HiddenLineRow key={line.id} line={line} topicId={topicId} />
        ))}
      </ul>
    </Disclosure>
  );
}

function HiddenLineRow({
  line,
  topicId,
}: {
  line: TopicLine;
  topicId: number;
}) {
  const {
    state: { busy },
  } = useMemories();
  const saveChange = useSaveChange();
  const handleShow = useCallback(() => {
    saveChange(
      showLinePayload(topicId, line.id),
      "Could not show this line."
    ).catch(() => undefined);
  }, [line.id, saveChange, topicId]);
  return (
    <li className="flex items-start justify-between gap-3 rounded-xl px-3 py-2">
      <p className="text-muted-foreground min-w-0 text-sm">{line.text}</p>
      <Button
        aria-label={`Show “${lineLabel(line.text)}”`}
        disabled={busy}
        onClick={handleShow}
        size="xs"
        type="button"
        variant="ghost"
      >
        Show
      </Button>
    </li>
  );
}

export function NotesSection({ detail }: { detail: TopicDetail }) {
  const {
    state: { busy },
  } = useMemories();
  const saveChange = useSaveChange();
  const fieldId = useId();
  // `null` shows the saved note. Typing makes a draft that is kept through
  // a refresh, so a Dream finish does not wipe what you were writing.
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? detail.note;
  const dirty = draft !== null && draft.trim() !== detail.note.trim();
  const tooLong = noteIsTooLong(value);
  const payload = dirty ? notePayload(detail.id, value) : null;
  useReportUnsaved(`note-${detail.id}`, dirty);
  const handleChange = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) => {
      setDraft(event.target.value);
    },
    []
  );
  const handleDiscard = useCallback(() => {
    setDraft(null);
  }, []);
  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (payload === null || busy) {
        return;
      }
      saveChange(payload, "Could not save your notes.")
        .then((saved) => {
          if (saved) {
            setDraft(null);
          }
        })
        .catch(() => undefined);
    },
    [busy, payload, saveChange]
  );
  return (
    <form className="px-3" onSubmit={handleSubmit}>
      <Field
        data-disabled={busy ? true : undefined}
        data-invalid={tooLong ? true : undefined}
      >
        <FieldLabel htmlFor={fieldId}>Your notes</FieldLabel>
        <Textarea
          aria-invalid={tooLong ? true : undefined}
          disabled={busy}
          id={fieldId}
          onChange={handleChange}
          rows={4}
          value={value}
        />
        {tooLong ? (
          <FieldError>Your notes are too long.</FieldError>
        ) : (
          <FieldDescription className="text-xs">
            Only you write here. Dream never changes your notes.
          </FieldDescription>
        )}
        <div className="flex items-center gap-2">
          <Button disabled={busy || payload === null} size="sm" type="submit">
            {busy ? <Spinner data-icon="inline-start" /> : null}
            Save notes
          </Button>
          {dirty ? (
            <Button
              disabled={busy}
              onClick={handleDiscard}
              size="sm"
              type="button"
              variant="secondary"
            >
              Discard changes
            </Button>
          ) : null}
        </div>
      </Field>
    </form>
  );
}
