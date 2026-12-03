"use client";

import { type ReactNode, useCallback, useId, useMemo, useState } from "react";
import { InfoTip } from "@/components/info-tip";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  type ExportFormat,
  type ExportMarkSummary,
  exportCounts,
} from "@/lib/reports/training.ts";
import { cn } from "@/lib/utils";

// The Export panel. It counts the rows each choice would give from a short
// summary of every mark, and its button is a link to the export route, which
// builds the file from the marks and the reports.

const systemTip =
  "Adds the Chat prompt each reply was written with. Leave it on so the model learns with the same prompt Sage ships.";
const toolsTip =
  "Keeps each search and what it returned, so the model learns when and how to search, not only how to talk.";
const holdoutTip =
  "Leaves out every example from the people you pick. Grade your next sweep on only those people, so the fine-tuned model is graded on journals it never trained on.";

export interface ExportPerson {
  count: number;
  person: string;
}

function rowsText(count: number): string {
  return count === 1 ? "1 row" : `${count} rows`;
}

function FormatCard({
  children,
  selected,
  title,
  value,
}: {
  children: ReactNode;
  selected: boolean;
  title: string;
  value: ExportFormat;
}) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the radio is a component inside the label
    <label
      className={cn(
        "flex cursor-pointer items-start gap-2.5 rounded-[10px] border px-3 py-2.5",
        selected ? "border-foreground" : "border-border"
      )}
    >
      <RadioGroupItem className="mt-[3px]" value={value} />
      <span className="min-w-0">
        <b className="font-semibold">{title}</b>
        <span className="text-muted-foreground block text-xs">{children}</span>
      </span>
    </label>
  );
}

function Option({
  checked,
  children,
  label,
  onChange,
  tip,
  tipLabel,
}: {
  checked: boolean;
  children?: ReactNode;
  label: string;
  onChange: (checked: boolean) => void;
  tip: string;
  tipLabel: string;
}) {
  const id = useId();
  const handleChange = useCallback(
    (next: boolean) => onChange(next),
    [onChange]
  );
  return (
    <div>
      <div className="flex items-center gap-2">
        <Checkbox checked={checked} id={id} onCheckedChange={handleChange} />
        <label className="cursor-pointer" htmlFor={id}>
          {label}
        </label>
        <InfoTip className="ml-0" label={tipLabel}>
          {tip}
        </InfoTip>
      </div>
      {children}
    </div>
  );
}

function PersonPick({
  held,
  onToggle,
  person,
}: {
  held: boolean;
  onToggle: (person: string, held: boolean) => void;
  person: ExportPerson;
}) {
  const id = useId();
  const handleChange = useCallback(
    (next: boolean) => onToggle(person.person, next),
    [onToggle, person.person]
  );
  return (
    <div className="flex items-center gap-2">
      <Checkbox checked={held} id={id} onCheckedChange={handleChange} />
      <label className="cursor-pointer" htmlFor={id}>
        {person.person}{" "}
        <span className="text-faint tabular-nums">{person.count}</span>
      </label>
    </div>
  );
}

/**
 * Chat examples or preference pairs, with the options an export has: the system
 * prompt, the tool calls, and the people to hold out. `day` is the date in the
 * file name, such as `2026-12-01`.
 */
export function ExportPanel({
  day,
  marks,
  people,
}: {
  day: string;
  marks: readonly ExportMarkSummary[];
  people: readonly ExportPerson[];
}) {
  const [format, setFormat] = useState<ExportFormat>("chat");
  const [system, setSystem] = useState(true);
  const [tools, setTools] = useState(true);
  const [holding, setHolding] = useState(false);
  const [held, setHeld] = useState<ReadonlySet<string>>(new Set());
  const holdout = useMemo(
    () => (holding ? held : new Set<string>()),
    [held, holding]
  );
  const none = useMemo(() => new Set<string>(), []);
  const chat = exportCounts(marks, { format: "chat", holdout: none, system });
  const pairs = exportCounts(marks, {
    format: "pairs",
    holdout: none,
    system,
  });
  const counts = exportCounts(marks, { format, holdout, system });
  const fileName = `sage-lora-${day}.jsonl`;
  const query = new URLSearchParams({
    format,
    system: system ? "1" : "0",
    tools: tools ? "1" : "0",
  });
  if (holdout.size > 0) {
    query.set("holdout", [...holdout].join(","));
  }
  const handleFormat = useCallback((value: unknown) => {
    setFormat(value === "pairs" ? "pairs" : "chat");
  }, []);
  const handleHolding = useCallback((next: boolean) => setHolding(next), []);
  const handleToggle = useCallback((person: string, next: boolean) => {
    setHeld((current) => {
      const copy = new Set(current);
      if (next) {
        copy.add(person);
      } else {
        copy.delete(person);
      }
      return copy;
    });
  }, []);
  const exportLabel = `Export ${counts.rows} ${counts.rows === 1 ? "example" : "examples"}`;
  return (
    <Card
      aria-labelledby="export-title"
      className="flex min-w-0 flex-[2_1_360px] flex-col gap-3.5 px-[22px] py-5"
      role="region"
    >
      <h2 className="text-[17px] leading-snug font-semibold" id="export-title">
        Export
      </h2>
      <fieldset className="flex flex-col gap-2 text-[13px]">
        <legend className="text-muted-foreground mb-1.5 text-xs">Format</legend>
        <RadioGroup onValueChange={handleFormat} value={format}>
          <FormatCard
            selected={format === "chat"}
            title="Chat examples"
            value="chat"
          >
            {rowsText(chat.rows + chat.leftOut)}: good examples, plus the
            preferred side of each pair
          </FormatCard>
          <FormatCard
            selected={format === "pairs"}
            title="Preference pairs"
            value="pairs"
          >
            {rowsText(pairs.rows + pairs.leftOut)}, each with a reply to prefer
            and one to avoid
          </FormatCard>
        </RadioGroup>
      </fieldset>
      <div className="flex flex-col gap-2 text-[13px]">
        <Option
          checked={system}
          label="Include the system prompt"
          onChange={setSystem}
          tip={systemTip}
          tipLabel="About the system prompt"
        />
        <Option
          checked={tools}
          label="Include tool calls and results"
          onChange={setTools}
          tip={toolsTip}
          tipLabel="About tool calls"
        />
        <Option
          checked={holding}
          label={
            holdout.size > 0
              ? `Hold out ${holdout.size} ${holdout.size === 1 ? "person" : "people"} for testing`
              : "Hold out people for testing"
          }
          onChange={handleHolding}
          tip={holdoutTip}
          tipLabel="About holding out"
        >
          {holding ? (
            <div className="mt-2 ml-6 flex flex-col gap-1.5">
              {people.length === 0 ? (
                <span className="text-muted-foreground text-xs">
                  No person has a mark yet.
                </span>
              ) : (
                people.map((person) => (
                  <PersonPick
                    held={held.has(person.person)}
                    key={person.person}
                    onToggle={handleToggle}
                    person={person}
                  />
                ))
              )}
            </div>
          ) : null}
        </Option>
      </div>
      <div className="bg-row-hover text-subtle-foreground rounded-lg px-2.5 py-2 font-mono text-xs break-all">
        {fileName}
      </div>
      {counts.rows === 0 ? (
        <Button
          className="h-[42px] text-sm font-semibold"
          disabled
          type="button"
        >
          {exportLabel}
        </Button>
      ) : (
        <Button
          className="h-[42px] text-sm font-semibold"
          nativeButton={false}
          render={
            <a
              download={fileName}
              href={`/training/export?${query.toString()}`}
            />
          }
          size="lg"
        >
          {exportLabel}
        </Button>
      )}
      <div className="text-muted-foreground -mt-1.5 flex flex-col gap-1 text-xs">
        {counts.leftOut > 0 ? (
          <span>{counts.leftOut} left out by the hold-out.</span>
        ) : null}
        {system && counts.withoutPrompt > 0 ? (
          <span>
            {rowsText(counts.withoutPrompt)} without the system prompt, because
            the prompt file changed since the sweep.
          </span>
        ) : null}
        {counts.rows === 0 && marks.length > 0 ? (
          <span>
            {format === "pairs"
              ? "Preference pairs need a pair. Write a better reply in the reader, or save one in compare."
              : "Chat examples need a good example or a pair."}
          </span>
        ) : null}
      </div>
    </Card>
  );
}
