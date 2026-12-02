"use client";

import {
  type ChangeEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import { saveGrade } from "@/app/calibration/actions";
import { CalibrationContext } from "@/components/calibration-context";
import { HoverTip } from "@/components/hover-tip";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  type CalibrationItem,
  type CalibrationSample,
  type CheckGrade,
  emptyDraft,
  type GradeDraft,
  type ItemState,
  itemState,
  maxNoteLength,
  type RubricGrade,
  rubricLevels,
  sampleProgress,
} from "@/lib/reports/calibration.ts";
import { checkHint, checkLabel } from "@/lib/reports/check-info.ts";
import { itemShortId } from "@/lib/reports/item-view.ts";
import { cn } from "@/lib/utils";

type Drafts = Record<string, GradeDraft | undefined>;

type SaveStatus =
  | { kind: "error"; reason: string }
  | { kind: "idle" }
  | { kind: "pending" }
  | { kind: "saved"; at: string }
  | { kind: "saving" };

interface Option {
  /** The colour of the button when it is the answer. */
  chosen: string;
  label: string;
  value: string;
}

const pressedBase =
  "border-input bg-card text-foreground hover:bg-muted aria-pressed:border-transparent aria-pressed:text-primary-foreground";

const saveDelayMs = 600;

// A chosen Pass is green, a chosen Fail is red, and a chosen N/A is grey. A
// chosen score is the page's dark button colour.
const checkOptions: Option[] = [
  {
    chosen: "aria-pressed:bg-pass aria-pressed:hover:bg-pass/90",
    label: "Pass",
    value: "pass",
  },
  {
    chosen: "aria-pressed:bg-fail aria-pressed:hover:bg-fail/90",
    label: "Fail",
    value: "fail",
  },
  {
    chosen:
      "aria-pressed:bg-muted-foreground aria-pressed:hover:bg-muted-foreground/90",
    label: "N/A",
    value: "na",
  },
];

const scoreChosen = "aria-pressed:bg-primary aria-pressed:hover:bg-primary/90";

const rubricOptions: Option[] = [
  ...rubricLevels.map((level) => ({
    chosen: scoreChosen,
    label: String(level),
    value: String(level),
  })),
  { chosen: scoreChosen, label: "N/A", value: "na" },
];

/** The answer a toggle shows: nothing, or the one value you picked. */
function checkValue(grade: CheckGrade | undefined): string[] {
  if (grade === undefined) {
    return [];
  }
  if (grade === null) {
    return ["na"];
  }
  return [grade ? "pass" : "fail"];
}

/** Null is N/A and undefined is no answer, as when you click a pressed toggle off. */
function checkFromValue(value: string | undefined): CheckGrade | undefined {
  if (value === "pass") {
    return true;
  }
  if (value === "fail") {
    return false;
  }
  return value === "na" ? null : undefined;
}

function rubricValue(grade: RubricGrade | undefined): string[] {
  if (grade === undefined) {
    return [];
  }
  return [grade === null ? "na" : String(grade)];
}

function rubricFromValue(value: string | undefined): RubricGrade | undefined {
  if (value === "na") {
    return null;
  }
  return rubricLevels.find((candidate) => String(candidate) === value);
}

/** A copy of the record without the key, so a toggle you click off goes back to unanswered. */
function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  return Object.fromEntries(
    Object.entries(record).filter(([name]) => name !== key)
  );
}

/** The first item with something left to grade, or the first item. */
function firstOpenIndex(sample: CalibrationSample, drafts: Drafts): number {
  const index = sample.items.findIndex(
    (item) => itemState(item, drafts[item.id]) !== "done"
  );
  return index === -1 ? 0 : index;
}

/** The first item after `index` that still has something to grade, or -1 when every later item is done. */
function nextOpenIndex(
  sample: CalibrationSample,
  drafts: Drafts,
  index: number
): number {
  return sample.items.findIndex(
    (item, position) =>
      position > index && itemState(item, drafts[item.id]) !== "done"
  );
}

const stateMark: Record<ItemState, string> = {
  done: "●",
  empty: "○",
  started: "◐",
};

const stateName: Record<ItemState, string> = {
  done: "graded",
  empty: "not started",
  started: "started",
};

export function GradingForm({
  initial,
  sample,
  sampleFile,
}: {
  initial: Drafts;
  sample: CalibrationSample;
  sampleFile: string;
}) {
  const [drafts, setDrafts] = useState<Drafts>(initial);
  const draftsRef = useRef<Drafts>(initial);
  const [index, setIndex] = useState(() => firstOpenIndex(sample, initial));
  const [status, setStatus] = useState<SaveStatus>({ kind: "idle" });
  const timers = useRef(new Map<string, number>());
  const queue = useRef<Promise<void>>(Promise.resolve());

  // Saves go one after another, each with the newest draft of its item.
  const persist = useCallback(
    (id: string) => {
      queue.current = queue.current.then(async () => {
        const draft = draftsRef.current[id];
        if (draft === undefined) {
          return;
        }
        setStatus({ kind: "saving" });
        try {
          const result = await saveGrade(sampleFile, { id, ...draft });
          setStatus(
            result.ok
              ? { at: result.gradedAt, kind: "saved" }
              : { kind: "error", reason: result.reason }
          );
        } catch {
          setStatus({
            kind: "error",
            reason: "Could not reach the dashboard.",
          });
        }
      });
    },
    [sampleFile]
  );

  const flush = useCallback(() => {
    for (const [id, timer] of timers.current) {
      window.clearTimeout(timer);
      persist(id);
    }
    timers.current.clear();
  }, [persist]);

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") {
        flush();
      }
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", flush);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [flush]);

  const update = useCallback(
    (id: string, change: (draft: GradeDraft) => GradeDraft) => {
      const next = change(draftsRef.current[id] ?? emptyDraft());
      draftsRef.current = { ...draftsRef.current, [id]: next };
      setDrafts(draftsRef.current);
      setStatus({ kind: "pending" });
      const earlier = timers.current.get(id);
      if (earlier !== undefined) {
        window.clearTimeout(earlier);
      }
      timers.current.set(
        id,
        window.setTimeout(() => {
          timers.current.delete(id);
          persist(id);
        }, saveDelayMs)
      );
    },
    [persist]
  );

  const onCheck = useCallback(
    (id: string, checkId: string, grade: CheckGrade | undefined) =>
      update(id, (current) => ({
        ...current,
        checks:
          grade === undefined
            ? without(current.checks, checkId)
            : { ...current.checks, [checkId]: grade },
      })),
    [update]
  );

  const onRubric = useCallback(
    (id: string, rubricId: string, grade: RubricGrade | undefined) =>
      update(id, (current) => ({
        ...current,
        rubric:
          grade === undefined
            ? without(current.rubric, rubricId)
            : { ...current.rubric, [rubricId]: grade },
      })),
    [update]
  );

  const onNote = useCallback(
    (id: string, note: string) =>
      update(id, (current) => ({ ...current, note })),
    [update]
  );

  const select = useCallback(
    (position: number) => {
      flush();
      setIndex(position);
    },
    [flush]
  );

  const progress = sampleProgress(sample, drafts);
  const item = sample.items[index];
  if (item === undefined) {
    return (
      <p className="text-muted-foreground text-sm">
        This sample has no items to grade.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-5">
      <ProgressBar progress={progress} status={status} />
      <div className="grid items-start gap-5 md:grid-cols-[15rem_minmax(0,1fr)]">
        <ItemList
          drafts={drafts}
          index={index}
          items={sample.items}
          onSelect={select}
        />
        <ItemForm
          draft={drafts[item.id] ?? emptyDraft()}
          index={index}
          item={item}
          key={item.id}
          nextOpen={nextOpenIndex(sample, drafts, index)}
          onCheck={onCheck}
          onNote={onNote}
          onRubric={onRubric}
          onSelect={select}
          total={sample.items.length}
        />
      </div>
    </div>
  );
}

function statusText(status: SaveStatus): string {
  switch (status.kind) {
    case "error":
      return `Not saved: ${status.reason}`;
    case "pending":
      return "Changes not saved yet";
    case "saved":
      return `Saved at ${new Date(status.at).toLocaleTimeString("en-US", { hour12: false })}`;
    case "saving":
      return "Saving…";
    default:
      return "Saves as you go";
  }
}

function ProgressBar({
  progress,
  status,
}: {
  progress: ReturnType<typeof sampleProgress>;
  status: SaveStatus;
}) {
  const share = progress.total === 0 ? 0 : progress.done / progress.total;
  return (
    <Card className="flex flex-col gap-2.5 px-[22px] py-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-[13px]">
        <p className="text-muted-foreground">
          <span className="text-foreground font-semibold tabular-nums">
            {progress.done} of {progress.total}
          </span>{" "}
          graded
          {progress.started > 0 ? `, ${progress.started} started` : ""}
        </p>
        <p
          aria-live="polite"
          className={cn(
            "text-xs",
            status.kind === "error" ? "text-fail-strong" : "text-faint"
          )}
        >
          {statusText(status)}
        </p>
      </div>
      <div
        aria-label="Grading progress"
        aria-valuemax={progress.total}
        aria-valuemin={0}
        aria-valuenow={progress.done}
        className="bg-muted h-2 overflow-hidden rounded-full"
        role="progressbar"
        tabIndex={-1}
      >
        <div
          className="bg-primary h-full rounded-full transition-[width]"
          style={{ width: `${share * 100}%` }}
        />
      </div>
    </Card>
  );
}

function ItemList({
  drafts,
  index,
  items,
  onSelect,
}: {
  drafts: Drafts;
  index: number;
  items: CalibrationItem[];
  onSelect: (position: number) => void;
}) {
  return (
    <Card
      aria-label="Items"
      className="gap-0 p-2 md:max-h-[75vh] md:overflow-y-auto"
      role="navigation"
    >
      <ul className="flex flex-col gap-0.5">
        {items.map((entry, position) => (
          <ItemButton
            current={position === index}
            entry={entry}
            key={entry.id}
            onSelect={onSelect}
            position={position}
            state={itemState(entry, drafts[entry.id])}
          />
        ))}
      </ul>
    </Card>
  );
}

function ItemButton({
  current,
  entry,
  onSelect,
  position,
  state,
}: {
  current: boolean;
  entry: CalibrationItem;
  onSelect: (position: number) => void;
  position: number;
  state: ItemState;
}) {
  const handleClick = useCallback(
    () => onSelect(position),
    [onSelect, position]
  );
  return (
    <li>
      <Button
        aria-current={current ? "true" : undefined}
        className="aria-[current=true]:bg-accent h-auto w-full justify-start gap-2 px-2 py-1.5 text-left text-[13px] font-normal aria-[current=true]:font-semibold"
        onClick={handleClick}
        variant="ghost"
      >
        <span
          aria-hidden="true"
          className={cn(
            "font-mono text-xs",
            state === "done" ? "text-pass" : "text-faint"
          )}
        >
          {stateMark[state]}
        </span>
        <span className="min-w-0 flex-1 truncate">
          {entry.itemId.length > 0 ? itemShortId(entry.itemId) : entry.id}
        </span>
        <span className="text-faint truncate text-xs">
          {entry.expect.length > 0 ? entry.expect : entry.kind}
        </span>
        <span className="sr-only">{stateName[state]}</span>
      </Button>
    </li>
  );
}

/** "person, item, kind": who wrote to Sage, the item, and what kind of message it is. */
function contextLine(item: CalibrationItem): string {
  return [
    item.person,
    item.itemId.length > 0 ? itemShortId(item.itemId) : item.id,
    item.expect.length > 0 ? item.expect : item.kind,
  ]
    .filter((part) => part.length > 0)
    .join(", ");
}

function ItemForm({
  draft,
  index,
  item,
  nextOpen,
  onCheck,
  onNote,
  onRubric,
  onSelect,
  total,
}: {
  draft: GradeDraft;
  index: number;
  item: CalibrationItem;
  /** The position of the next item with something left to grade, or -1. */
  nextOpen: number;
  onCheck: (id: string, checkId: string, grade: CheckGrade | undefined) => void;
  onNote: (id: string, note: string) => void;
  onRubric: (
    id: string,
    rubricId: string,
    grade: RubricGrade | undefined
  ) => void;
  onSelect: (position: number) => void;
  total: number;
}) {
  return (
    <Card
      aria-label="Reply to grade"
      className="flex min-w-0 flex-row flex-wrap gap-x-6 gap-y-5 px-[22px] py-5"
      role="region"
    >
      <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-3">
        <HoverTip content={item.id}>
          <p className="text-faint w-fit text-xs">{contextLine(item)}</p>
        </HoverTip>
        {item.context === undefined ? null : (
          <CalibrationContext context={item.context} />
        )}
        <div>
          <p className="text-faint mb-1.5 text-xs">Person</p>
          <p className="bg-muted rounded-xl px-4 py-3 font-serif text-base leading-[1.5] whitespace-pre-wrap">
            {item.message.length > 0 ? item.message : "(no message)"}
          </p>
        </div>
        <div>
          <p className="text-faint mb-1.5 text-xs">Sage</p>
          <p className="px-1 font-serif text-base leading-[1.6] whitespace-pre-wrap">
            {item.reply.length > 0 ? item.reply : "(no reply)"}
          </p>
        </div>
      </div>

      <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-2">
        {item.checks.length > 0 ? (
          <fieldset className="flex flex-col gap-1">
            <legend className="sr-only">Checks</legend>
            <p className="text-muted-foreground mb-1 text-xs">
              Pass when the sentence is true. N/A when the check does not apply.
            </p>
            {item.checks.map((id) => (
              <CheckQuestion
                grade={draft.checks[id]}
                id={id}
                itemId={item.id}
                key={id}
                onCheck={onCheck}
              />
            ))}
          </fieldset>
        ) : null}

        {item.rubric.length > 0 ? (
          <fieldset className="mt-2 flex flex-col gap-1">
            <legend className="text-muted-foreground text-xs font-semibold">
              Rubric, 1 to 5
            </legend>
            <p className="text-muted-foreground mb-1 text-xs">
              5 means the sentence is fully true. N/A when it does not apply.
            </p>
            {item.rubric.map((id) => (
              <RubricQuestion
                grade={draft.rubric[id]}
                id={id}
                itemId={item.id}
                key={id}
                onRubric={onRubric}
              />
            ))}
          </fieldset>
        ) : null}

        <NoteField itemId={item.id} note={draft.note} onNote={onNote} />

        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <StepButton
              disabled={index === 0}
              label="Previous"
              onSelect={onSelect}
              target={index - 1}
            />
            <span className="text-faint font-mono text-xs">
              {index + 1} of {total}
            </span>
          </div>
          <div className="flex gap-2">
            <StepButton
              disabled={index >= total - 1}
              label="Skip"
              onSelect={onSelect}
              target={index + 1}
            />
            <StepButton
              disabled={nextOpen === -1}
              label="Next reply"
              onSelect={onSelect}
              primary
              target={nextOpen}
            />
          </div>
        </div>
      </div>
    </Card>
  );
}

function StepButton({
  disabled,
  label,
  onSelect,
  primary = false,
  target,
}: {
  disabled: boolean;
  label: string;
  onSelect: (position: number) => void;
  primary?: boolean;
  target: number;
}) {
  const handleClick = useCallback(() => onSelect(target), [onSelect, target]);
  return (
    <Button
      className={cn(
        "h-10 px-3.5 text-[13px] font-semibold",
        !primary && "bg-card dark:bg-card"
      )}
      disabled={disabled}
      onClick={handleClick}
      type="button"
      variant={primary ? "default" : "outline"}
    >
      {label}
    </Button>
  );
}

function NoteField({
  itemId,
  note,
  onNote,
}: {
  itemId: string;
  note: string;
  onNote: (id: string, note: string) => void;
}) {
  const handleChange = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) =>
      onNote(itemId, event.target.value),
    [itemId, onNote]
  );
  return (
    <div className="mt-2 flex flex-col gap-1.5">
      <label
        className="text-muted-foreground text-xs font-semibold"
        htmlFor={`note-${itemId}`}
      >
        Note
      </label>
      <Textarea
        className="bg-card dark:bg-card min-h-20 text-[13px] md:text-[13px]"
        id={`note-${itemId}`}
        maxLength={maxNoteLength}
        onChange={handleChange}
        placeholder="Why you graded it this way. Optional."
        value={note}
      />
    </div>
  );
}

function CheckQuestion({
  grade,
  id,
  itemId,
  onCheck,
}: {
  grade: CheckGrade | undefined;
  id: string;
  itemId: string;
  onCheck: (id: string, checkId: string, grade: CheckGrade | undefined) => void;
}) {
  const handleChange = useCallback(
    (next: string[]) => onCheck(itemId, id, checkFromValue(next[0])),
    [id, itemId, onCheck]
  );
  return (
    <Question
      hint={checkHint(id)}
      id={id}
      label={checkLabel(id)}
      minWidth="min-w-11"
      onValueChange={handleChange}
      options={checkOptions}
      value={checkValue(grade)}
    />
  );
}

function RubricQuestion({
  grade,
  id,
  itemId,
  onRubric,
}: {
  grade: RubricGrade | undefined;
  id: string;
  itemId: string;
  onRubric: (
    id: string,
    rubricId: string,
    grade: RubricGrade | undefined
  ) => void;
}) {
  const handleChange = useCallback(
    (next: string[]) => onRubric(itemId, id, rubricFromValue(next[0])),
    [id, itemId, onRubric]
  );
  return (
    <Question
      hint={checkHint(id)}
      id={id}
      label={checkLabel(id)}
      minWidth="min-w-9"
      onValueChange={handleChange}
      options={rubricOptions}
      value={rubricValue(grade)}
    />
  );
}

/** One thing to answer: its name and what it asks, with the buttons to answer it on the right. */
function Question({
  hint,
  id,
  label,
  minWidth,
  onValueChange,
  options,
  value,
}: {
  hint: string;
  id: string;
  label: string;
  minWidth: string;
  onValueChange: (next: string[]) => void;
  options: Option[];
  value: string[];
}) {
  return (
    <div className="grid min-h-10 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-1 text-[13px]">
      <div className="min-w-0">
        <span>{label}</span>
        {hint.length > 0 ? (
          <span className="text-muted-foreground block text-xs">{hint}</span>
        ) : null}
      </div>
      <ToggleGroup
        aria-label={label}
        data-check={id}
        onValueChange={onValueChange}
        spacing={1}
        value={value}
        variant="outline"
      >
        {options.map((option) => (
          <ToggleGroupItem
            className={cn(
              "h-8 rounded-[7px] px-2 text-xs font-semibold",
              minWidth,
              pressedBase,
              option.chosen
            )}
            key={option.value}
            value={option.value}
          >
            {option.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  );
}
