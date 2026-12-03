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
        className={cn(
          "bg-card dark:bg-card h-9 max-w-full min-w-0 text-[13px] font-medium data-[size=default]:h-9",
          className
        )}
        ref={triggerRef}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>
        <SelectGroup>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
