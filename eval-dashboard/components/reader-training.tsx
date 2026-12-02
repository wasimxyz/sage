"use client";

import {
  type ChangeEvent,
  useCallback,
  useId,
  useState,
  useTransition,
} from "react";

import { InfoTip } from "@/components/info-tip";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

// The "Use for fine-tuning" panel of the Reader. It draws the buttons and the
// editor and calls the two functions it is given: nothing here knows where a
// mark is stored. The Reader draws it only when it is given `training`.

export type TrainingMarkType = "bad" | "good" | "pair";

/**
 * What is saved for one reply. A pair holds the better reply the person wrote.
 * A pair made in compare holds none: its reply is the one that beat another
 * setup's, so `fromCompare` is set and the panel does not ask for a rewrite.
 */
export interface TrainingMark {
  better?: string;
  fromCompare?: boolean;
  type: TrainingMarkType;
}

/** One Sage reply the panel can mark. */
export interface TrainingReply {
  /** What the reply is called in the select, such as "Reply 2, exchange 2". */
  label: string;
  /** The mark saved for the reply now. Missing when it has none. */
  mark?: TrainingMark;
  /** The reply's `position` in the item's turns, from 1. */
  turn: number;
}

export type TrainingResult = { ok: true } | { message: string; ok: false };

export interface TrainingControls {
  /** Removes the mark of the reply at `turn`. */
  clear: (turn: number) => Promise<TrainingResult>;
  /** Why saving is off, such as when the dashboard is not running under `make eval-dashboard-dev`. The panel shows it and disables its buttons. */
  disabledReason?: string;
  /** One entry for each Sage reply of the item, in order. */
  replies: readonly TrainingReply[];
  /** Saves the mark of the reply at `turn`, or replaces the one it has. A pair needs `better`. */
  save: (input: {
    better?: string;
    turn: number;
    type: TrainingMarkType;
  }) => Promise<TrainingResult>;
}

const tip =
  "Mark replies to build a dataset for LoRA fine-tuning. A good example teaches the model to copy a reply. A better reply you write saves a pair: yours as the one to prefer, Sage's as the one to avoid. Export from Training data.";

const noteOf: Record<TrainingMarkType, string> = {
  bad: "Saved as a bad example",
  good: "Saved as a good example",
  pair: "Saved as a pair",
};

const choices: { label: string; type: TrainingMarkType }[] = [
  { label: "Good example", type: "good" },
  { label: "Bad example", type: "bad" },
  { label: "Write a better reply", type: "pair" },
];

function ChoiceButton({
  choice,
  disabled,
  on,
  onChoose,
}: {
  choice: { label: string; type: TrainingMarkType };
  disabled: boolean;
  on: boolean;
  onChoose: (type: TrainingMarkType) => void;
}) {
  const handleClick = useCallback(
    () => onChoose(choice.type),
    [choice.type, onChoose]
  );
  return (
    <Button
      aria-pressed={on}
      className={cn(
        "h-10 px-3.5 text-[13px] font-semibold",
        !on && "bg-card dark:bg-card"
      )}
      disabled={disabled}
      onClick={handleClick}
      type="button"
      variant={on ? "default" : "outline"}
    >
      {choice.label}
    </Button>
  );
}

export function TrainingPanel({ training }: { training: TrainingControls }) {
  const { clear, disabledReason, replies, save } = training;
  const [selected, setSelected] = useState(0);
  const [marks, setMarks] = useState<Record<number, TrainingMark | undefined>>(
    () => Object.fromEntries(replies.map((reply) => [reply.turn, reply.mark]))
  );
  const [drafts, setDrafts] = useState<Record<number, string>>(() =>
    Object.fromEntries(
      replies.map((reply) => [reply.turn, reply.mark?.better ?? ""])
    )
  );
  const [writing, setWriting] = useState<Record<number, boolean>>({});
  const [message, setMessage] = useState<string | undefined>();
  const [pending, startTransition] = useTransition();
  const draftId = useId();

  const active = replies[selected] ?? replies[0];
  const turn = active?.turn ?? 0;
  const mark = marks[turn];
  const rewritten = mark?.type === "pair" && mark.fromCompare !== true;
  const open = writing[turn] === true || rewritten;
  const draft = drafts[turn] ?? "";
  const locked = disabledReason !== undefined || pending;

  const run = useCallback(
    (action: () => Promise<TrainingResult>, done: () => void) => {
      setMessage(undefined);
      startTransition(async () => {
        const result = await action();
        if (result.ok) {
          done();
        } else {
          setMessage(result.message);
        }
      });
    },
    []
  );

  const choose = useCallback(
    (type: TrainingMarkType) => {
      if (type === "pair") {
        if (rewritten) {
          run(
            () => clear(turn),
            () => {
              setMarks((current) => ({ ...current, [turn]: undefined }));
              setWriting((current) => ({ ...current, [turn]: false }));
            }
          );
        } else {
          setWriting((current) => ({ ...current, [turn]: !current[turn] }));
        }
        return;
      }
      if (mark?.type === type) {
        run(
          () => clear(turn),
          () => setMarks((current) => ({ ...current, [turn]: undefined }))
        );
        return;
      }
      run(
        () => save({ turn, type }),
        () => {
          setMarks((current) => ({ ...current, [turn]: { type } }));
          setWriting((current) => ({ ...current, [turn]: false }));
        }
      );
    },
    [clear, mark?.type, rewritten, run, save, turn]
  );

  const savePair = useCallback(() => {
    const better = draft.trim();
    run(
      () => save({ better, turn, type: "pair" }),
      () =>
        setMarks((current) => ({
          ...current,
          [turn]: { better, type: "pair" },
        }))
    );
  }, [draft, run, save, turn]);

  const handleReply = useCallback((event: ChangeEvent<HTMLSelectElement>) => {
    setSelected(Number(event.target.value));
    setMessage(undefined);
  }, []);
  const handleDraft = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) =>
      setDrafts((all) => ({ ...all, [turn]: event.target.value })),
    [turn]
  );
  if (active === undefined) {
    return null;
  }
  let note = "Not marked";
  if (mark?.fromCompare === true) {
    note = "Saved as a pair in compare";
  } else if (mark !== undefined) {
    note = noteOf[mark.type];
  } else if (open) {
    note = "Not saved yet";
  }
  return (
    <section
      aria-labelledby="training-title"
      className="bg-card flex flex-col gap-3 rounded-[14px] border px-4 py-[18px] sm:px-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center">
          <h2 className="text-base font-semibold" id="training-title">
            Use for fine-tuning
          </h2>
          <InfoTip label="About training data">{tip}</InfoTip>
        </div>
        <span
          aria-live="polite"
          className={cn(
            "text-xs",
            message === undefined ? "text-muted-foreground" : "text-fail-strong"
          )}
        >
          {message ?? disabledReason ?? note}
        </span>
      </div>
      {replies.length > 1 ? (
        <div className="text-muted-foreground flex items-center gap-2 text-[13px]">
          <span aria-hidden="true">Reply</span>
          <NativeSelect
            aria-label="Reply"
            className="bg-card text-foreground dark:bg-card h-9 w-auto max-w-full rounded-lg px-2.5 text-[13px] font-medium"
            onChange={handleReply}
            value={selected}
          >
            {replies.map((candidate, index) => (
              <option key={candidate.turn} value={index}>
                {candidate.label}
              </option>
            ))}
          </NativeSelect>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {choices.map((choice) => (
          <ChoiceButton
            choice={choice}
            disabled={locked}
            key={choice.type}
            on={choice.type === "pair" ? open : mark?.type === choice.type}
            onChoose={choose}
          />
        ))}
      </div>
      {open ? (
        <>
          <label
            className="text-muted-foreground flex flex-col gap-1.5 text-xs"
            htmlFor={draftId}
          >
            Your better reply
            <Textarea
              className="text-foreground bg-card dark:bg-card min-h-[104px] resize-y px-3 py-2.5 font-serif text-base leading-[1.55] md:text-base"
              disabled={locked}
              id={draftId}
              onChange={handleDraft}
              rows={4}
              value={draft}
            />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              className="h-10 px-4 text-[13px] font-semibold"
              disabled={locked || draft.trim().length === 0}
              onClick={savePair}
              type="button"
            >
              Save pair
            </Button>
            <span className="text-muted-foreground text-xs">
              Saves a pair for this reply. The export adds the conversation, and
              can add the tool calls and the system prompt.
            </span>
          </div>
        </>
      ) : null}
    </section>
  );
}
