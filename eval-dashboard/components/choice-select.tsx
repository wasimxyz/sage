"use client";

import { type Ref, useCallback } from "react";

import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

export interface ChoiceOption {
  label: string;
  value: string;
}

/**
 * The shadcn select every dropdown in the dashboard uses. With `name`, it
 * keeps a hidden field, so a form sends the choice like a native select.
 */
export function ChoiceSelect({
  className,
  label,
  name,
  onValueChange,
  options,
  triggerRef,
  value,
}: {
  className?: string;
  /** Read by a screen reader. Show it beside the select yourself when it should be seen. */
  label: string;
  name?: string;
  onValueChange: (value: string) => void;
  options: readonly ChoiceOption[];
  triggerRef?: Ref<HTMLButtonElement>;
  value: string;
}) {
  const handleChange = useCallback(
    (next: string | null) => {
      if (typeof next === "string") {
        onValueChange(next);
      }
    },
    [onValueChange]
  );
  return (
    <Select
      items={options}
      name={name}
      onValueChange={handleChange}
      value={value}
    >
      <SelectTrigger
        aria-label={label}
        className={cn("max-w-full min-w-0 font-semibold", className)}
        ref={triggerRef}
      >
        <SelectValue />
      </SelectTrigger>
      {/* At least as wide as the button, and wider when a name needs it. */}
      <SelectContent
        align="start"
        alignItemWithTrigger={false}
        className="w-auto max-w-(--available-width) min-w-[max(9rem,var(--anchor-width))]"
      >
        <SelectGroup>
          {options.map((option) => (
            <SelectItem
              className="*:[div]:shrink *:[div]:whitespace-normal"
              key={option.value}
              value={option.value}
            >
              {option.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
