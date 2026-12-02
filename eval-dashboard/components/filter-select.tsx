"use client";

import { useCallback, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { ChoiceSelect } from "@/components/choice-select";
import { cn } from "@/lib/utils";

export interface FilterOption {
  label: string;
  value: string;
}

/**
 * A select with its label beside it. Put it in an `AutoSubmitForm`: a choice
 * sends the form at once, with the choice in the address. `hideLabel` keeps
 * the label for a screen reader only.
 */
export function FilterSelect({
  className,
  hideLabel = false,
  label,
  name,
  options,
  value,
}: {
  className?: string;
  hideLabel?: boolean;
  label: string;
  name: string;
  options: readonly FilterOption[];
  value: string;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [current, setCurrent] = useState(value);
  const [shown, setShown] = useState(value);
  // A new page brings a new value. Take it, so the select shows the address.
  if (shown !== value) {
    setShown(value);
    setCurrent(value);
  }
  const handleChange = useCallback((next: string) => {
    // The hidden field must hold the choice before the form reads it.
    flushSync(() => setCurrent(next));
    trigger.current?.closest("form")?.requestSubmit();
  }, []);
  return (
    <div
      className={cn(
        "text-muted-foreground flex min-w-0 items-center gap-2 text-[13px]",
        className
      )}
    >
      {hideLabel ? null : <span aria-hidden="true">{label}</span>}
      <ChoiceSelect
        label={label}
        name={name}
        onValueChange={handleChange}
        options={options}
        triggerRef={trigger}
        value={current}
      />
    </div>
  );
}
