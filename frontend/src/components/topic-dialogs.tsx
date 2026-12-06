import { PlusIcon } from "lucide-react";
import {
  type ChangeEvent,
  type FormEvent,
  useCallback,
  useId,
  useMemo,
  useState,
} from "react";
import { toast } from "sonner";

import type { TopicKind, TopicSummary } from "@/bridge";
import { useMemories } from "@/components/memories-provider";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogActions,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { isTopicKind, topicKindLabel, topicKinds } from "@/lib/group-topics";
import {
  type Confirmation,
  mergeCandidates,
  mergeConfirmation,
  mergeRequest,
  mergeToast,
  removeConfirmation,
  removeToast,
} from "@/lib/topic-actions";
import {
  maxNameBytes,
  maxOtherNames,
  nameProblem,
  newTopicPayload,
  otherNamesPayload,
  otherNamesProblem,
  otherNamesText,
  parseOtherNames,
  renamePayload,
} from "@/lib/topic-edits";
import { topicErrorMessage } from "@/lib/topic-errors";

const kindItems = topicKinds.map((kind) => ({
  label: topicKindLabel(kind),
  value: kind,
}));

/**
 * Closing is refused while a change is saving, so a dialog never goes away
 * with its answer still on the way.
 */
function useGuardedClose(busy: boolean, onClose: () => void) {
  return useCallback(
    (open: boolean) => {
      if (!(open || busy)) {
        onClose();
      }
    },
    [busy, onClose]
  );
}

function DialogFormActions({
  busy,
  canSave,
  label,
}: {
  busy: boolean;
  canSave: boolean;
  label: string;
}) {
  return (
    <DialogActions>
      <DialogClose disabled={busy} render={<Button variant="secondary" />}>
        Cancel
      </DialogClose>
      <Button disabled={!canSave || busy} type="submit">
        {busy ? <Spinner data-icon="inline-start" /> : null}
        {label}
      </Button>
    </DialogActions>
  );
}

/** The button that opens the Add a topic form, and the form. */
export function AddTopicButton({
  size = "sm",
  variant = "default",
}: {
  size?: "default" | "sm";
  variant?: "default" | "secondary";
}) {
  const {
    state: { busy },
  } = useMemories();
  const [open, setOpen] = useState(false);
  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (next || !busy) {
        setOpen(next);
      }
    },
    [busy]
  );
  const handleDone = useCallback(() => {
    setOpen(false);
  }, []);
  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogTrigger
        render={
          <Button size={size} type="button" variant={variant}>
            <PlusIcon data-icon="inline-start" />
            Add a topic
          </Button>
        }
      />
      <DialogContent className="sm:max-w-md">
        <AddTopicForm onDone={handleDone} />
      </DialogContent>
    </Dialog>
  );
}

function AddTopicForm({ onDone }: { onDone: () => void }) {
  const {
    actions: { openTopic, save },
    state: { busy },
  } = useMemories();
  const nameId = useId();
  const kindId = useId();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<TopicKind>("person");
  const [error, setError] = useState<string | null>(null);
  const payload = newTopicPayload(name, kind);
  const tooLong = nameProblem(name) === "too-long";
  const handleNameChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      setName(event.target.value);
      setError(null);
    },
    []
  );
  const handleKindChange = useCallback((next: string | null) => {
    if (isTopicKind(next)) {
      setKind(next);
    }
  }, []);
  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (payload === null || busy) {
        return;
      }
      save(payload)
        .then((id) => {
          onDone();
          openTopic(id);
        })
        .catch((caught: unknown) => {
          setError(topicErrorMessage(caught, "Could not add this topic."));
        });
    },
    [busy, onDone, openTopic, payload, save]
  );
  const message =
    error ?? (tooLong ? `Use ${maxNameBytes} characters or fewer.` : null);
  return (
    <form className="contents" onSubmit={handleSubmit}>
      <DialogHeader>
        <DialogTitle>Add a topic</DialogTitle>
        <DialogDescription>
          A person, place, pet, or project to keep a page for. It keeps its page
          even before an entry names it.
        </DialogDescription>
      </DialogHeader>
      <FieldGroup>
        <Field
          data-disabled={busy ? true : undefined}
          data-invalid={message === null ? undefined : true}
        >
          <FieldLabel htmlFor={nameId}>Name</FieldLabel>
          <Input
            aria-invalid={message === null ? undefined : true}
            autoComplete="off"
            disabled={busy}
            id={nameId}
            onChange={handleNameChange}
            value={name}
          />
          {message === null ? null : <FieldError>{message}</FieldError>}
        </Field>
        <Field data-disabled={busy ? true : undefined}>
          <FieldLabel htmlFor={kindId}>Kind</FieldLabel>
          <Select
            disabled={busy}
            items={kindItems}
            onValueChange={handleKindChange}
            value={kind}
          >
            <SelectTrigger className="w-full" id={kindId}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {kindItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
      </FieldGroup>
      <DialogFormActions
        busy={busy}
        canSave={payload !== null}
        label="Add topic"
      />
    </form>
  );
}

/** Shared by the dialogs a topic's menu opens. */
interface TopicDialogProps {
  onClose: () => void;
  topic: { id: number; name: string; otherNames: string[] };
}

export function RenameTopicDialog({ onClose, topic }: TopicDialogProps) {
  const {
    actions: { save },
    state: { busy },
  } = useMemories();
  const nameId = useId();
  const [name, setName] = useState(topic.name);
  const [error, setError] = useState<string | null>(null);
  const payload = renamePayload(topic.id, topic.name, name);
  const handleOpenChange = useGuardedClose(busy, onClose);
  const handleNameChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      setName(event.target.value);
      setError(null);
    },
    []
  );
  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (payload === null || busy) {
        return;
      }
      save(payload)
        .then(onClose)
        .catch((caught: unknown) => {
          setError(topicErrorMessage(caught, "Could not rename this topic."));
        });
    },
    [busy, onClose, payload, save]
  );
  const message =
    error ??
    (nameProblem(name) === "too-long"
      ? `Use ${maxNameBytes} characters or fewer.`
      : null);
  return (
    <Dialog onOpenChange={handleOpenChange} open>
      <DialogContent className="sm:max-w-md">
        <form className="contents" onSubmit={handleSubmit}>
          <DialogHeader>
            <DialogTitle>Rename topic</DialogTitle>
            <DialogDescription>
              Dream finds this topic by its name. To keep the old name working,
              add it under Other names.
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field
              data-disabled={busy ? true : undefined}
              data-invalid={message === null ? undefined : true}
            >
              <FieldLabel htmlFor={nameId}>Name</FieldLabel>
              <Input
                aria-invalid={message === null ? undefined : true}
                autoComplete="off"
                disabled={busy}
                id={nameId}
                onChange={handleNameChange}
                value={name}
              />
              {message === null ? null : <FieldError>{message}</FieldError>}
            </Field>
          </FieldGroup>
          <DialogFormActions
            busy={busy}
            canSave={payload !== null}
            label="Save"
          />
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function OtherNamesDialog({ onClose, topic }: TopicDialogProps) {
  const {
    actions: { save },
    state: { busy },
  } = useMemories();
  const fieldId = useId();
  const [text, setText] = useState(otherNamesText(topic.otherNames));
  const [error, setError] = useState<string | null>(null);
  const names = useMemo(
    () => parseOtherNames(text, topic.name),
    [text, topic.name]
  );
  const problem = otherNamesProblem(names);
  const payload = otherNamesPayload(topic.id, topic.otherNames, names);
  const handleOpenChange = useGuardedClose(busy, onClose);
  const handleChange = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) => {
      setText(event.target.value);
      setError(null);
    },
    []
  );
  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (payload === null || busy) {
        return;
      }
      save(payload)
        .then(onClose)
        .catch((caught: unknown) => {
          setError(topicErrorMessage(caught, "Could not save these names."));
        });
    },
    [busy, onClose, payload, save]
  );
  let message = error;
  if (message === null && problem === "too-many") {
    message = `Use ${maxOtherNames} other names or fewer.`;
  } else if (message === null && problem === "too-long") {
    message = `Keep each name to ${maxNameBytes} characters or fewer.`;
  }
  return (
    <Dialog onOpenChange={handleOpenChange} open>
      <DialogContent className="sm:max-w-md">
        <form className="contents" onSubmit={handleSubmit}>
          <DialogHeader>
            <DialogTitle>Other names</DialogTitle>
            <DialogDescription>
              Nicknames and spellings that mean {topic.name}. Dream counts a
              mention of any of them.
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field
              data-disabled={busy ? true : undefined}
              data-invalid={message === null ? undefined : true}
            >
              <FieldLabel htmlFor={fieldId}>Other names</FieldLabel>
              <Textarea
                aria-invalid={message === null ? undefined : true}
                disabled={busy}
                id={fieldId}
                onChange={handleChange}
                rows={5}
                value={text}
              />
              <FieldDescription>Put one name on each line.</FieldDescription>
              {message === null ? null : <FieldError>{message}</FieldError>}
            </Field>
          </FieldGroup>
          <DialogFormActions
            busy={busy}
            canSave={payload !== null}
            label="Save"
          />
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Picks another topic and folds it into this one. A second step names both
 * topics before anything changes.
 */
export function MergeTopicDialog({
  onClose,
  topic,
}: {
  onClose: () => void;
  topic: { id: number; name: string };
}) {
  const {
    actions: { merge },
    state: { busy, topics },
  } = useMemories();
  const pickId = useId();
  const candidates = useMemo(
    () => mergeCandidates(topics, topic.id),
    [topic.id, topics]
  );
  const items = useMemo(
    () =>
      candidates.map((candidate) => ({
        label: candidateLabel(candidate),
        value: String(candidate.id),
      })),
    [candidates]
  );
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const picked = candidates.find((item) => String(item.id) === pickedId);
  const handleOpenChange = useGuardedClose(busy, onClose);
  const handlePick = useCallback((next: string | null) => {
    setPickedId(next);
  }, []);
  const handleContinue = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (picked !== undefined) {
        setConfirming(true);
      }
    },
    [picked]
  );
  const handleBack = useCallback(() => {
    setConfirming(false);
  }, []);
  const handleConfirm = useCallback(() => {
    if (picked === undefined || busy) {
      return;
    }
    const request = mergeRequest(topic.id, picked.id);
    merge(request.into, request.from)
      .then(() => {
        toast(mergeToast(topic.name, picked.name));
        onClose();
      })
      .catch((caught: unknown) => {
        setConfirming(false);
        toast.error(topicErrorMessage(caught, "Could not merge these topics."));
      });
  }, [busy, merge, onClose, picked, topic.id, topic.name]);

  if (confirming && picked !== undefined) {
    const copy = mergeConfirmation(topic.name, picked.name);
    return (
      <Dialog onOpenChange={handleOpenChange} open>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{copy.title}</DialogTitle>
            <DialogDescription>{copy.description}</DialogDescription>
          </DialogHeader>
          <DialogActions>
            <Button
              disabled={busy}
              onClick={handleBack}
              type="button"
              variant="secondary"
            >
              Back
            </Button>
            <Button
              disabled={busy}
              onClick={handleConfirm}
              type="button"
              variant="destructive"
            >
              {busy ? <Spinner data-icon="inline-start" /> : null}
              {copy.confirmLabel}
            </Button>
          </DialogActions>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog onOpenChange={handleOpenChange} open>
      <DialogContent className="sm:max-w-md">
        <form className="contents" onSubmit={handleContinue}>
          <DialogHeader>
            <DialogTitle>Merge with another topic</DialogTitle>
            <DialogDescription>
              Pick a topic to fold into {topic.name}. You will see what changes
              before anything does.
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor={pickId}>Topic to fold in</FieldLabel>
              <Select
                disabled={candidates.length === 0}
                items={items}
                onValueChange={handlePick}
                value={pickedId}
              >
                <SelectTrigger className="w-full" id={pickId}>
                  <SelectValue placeholder="Pick a topic" />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {items.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              {candidates.length === 0 ? (
                <FieldDescription>
                  There is no other topic yet.
                </FieldDescription>
              ) : null}
            </Field>
          </FieldGroup>
          <DialogActions>
            <DialogClose render={<Button variant="secondary" />}>
              Cancel
            </DialogClose>
            <Button disabled={picked === undefined} type="submit">
              Continue
            </Button>
          </DialogActions>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function candidateLabel(topic: TopicSummary): string {
  return `${topic.name} (${topicKindLabel(topic.kind).toLowerCase()})`;
}

/** The question before Hide, Delete, or any other change that cannot be undone. */
export function ConfirmDialog({
  busy,
  confirmation,
  onClose,
  onConfirm,
}: {
  busy: boolean;
  confirmation: Confirmation;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const handleOpenChange = useGuardedClose(busy, onClose);
  return (
    <Dialog onOpenChange={handleOpenChange} open>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{confirmation.title}</DialogTitle>
          <DialogDescription>{confirmation.description}</DialogDescription>
        </DialogHeader>
        <DialogActions>
          <DialogClose disabled={busy} render={<Button variant="secondary" />}>
            Cancel
          </DialogClose>
          <Button
            disabled={busy}
            onClick={onConfirm}
            type="button"
            variant="destructive"
          >
            {busy ? <Spinner data-icon="inline-start" /> : null}
            {confirmation.confirmLabel}
          </Button>
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}

/** Hide for a topic Dream made, Delete for one you made. */
export function RemoveTopicDialog({
  onClose,
  topic,
}: {
  onClose: () => void;
  topic: Pick<TopicSummary, "id" | "name" | "origin">;
}) {
  const {
    actions: { remove },
    state: { busy },
  } = useMemories();
  const handleConfirm = useCallback(() => {
    if (busy) {
      return;
    }
    remove(topic.id)
      .then((deleted) => {
        toast(removeToast(topic.name, deleted));
        onClose();
      })
      .catch((caught: unknown) => {
        toast.error(topicErrorMessage(caught, "Could not remove this topic."));
        onClose();
      });
  }, [busy, onClose, remove, topic.id, topic.name]);
  return (
    <ConfirmDialog
      busy={busy}
      confirmation={removeConfirmation(topic)}
      onClose={onClose}
      onConfirm={handleConfirm}
    />
  );
}
