import { useCallback, useMemo } from "react";

import { settingsSelectClassName } from "@/components/settings-section";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { modelDisplayName } from "@/lib/model-names";
import { cn } from "@/lib/utils";

export interface ModelOption {
  disabled?: boolean;
  label: string;
  value: string;
}

/**
 * The options for a model picker: each pulled model by its name, and the
 * current choice when it is not downloaded, so the picker still shows it.
 */
export function modelOptions(
  names: readonly string[],
  current: string | null
): ModelOption[] {
  const options: ModelOption[] = names.map((name) => ({
    label: modelDisplayName(name),
    value: name,
  }));
  if (current !== null && current.length > 0 && !names.includes(current)) {
    options.unshift({
      disabled: true,
      label: `${modelDisplayName(current)} (not downloaded)`,
      value: current,
    });
  }
  return options;
}

/** A Settings dropdown of models, or of anything else with a label. */
export function SettingsModelSelect({
  className,
  disabled,
  label,
  onChange,
  options,
  value,
}: {
  className?: string;
  disabled?: boolean;
  /** The accessible name, since the row's title is not a label element. */
  label: string;
  onChange: (value: string) => void;
  options: readonly ModelOption[];
  value: string;
}) {
  const items = useMemo(
    () =>
      options.map(({ label: text, value: key }) => ({
        label: text,
        value: key,
      })),
    [options]
  );
  const handleValueChange = useCallback(
    (next: string | null) => {
      if (next !== null && next !== value) {
        onChange(next);
      }
    },
    [onChange, value]
  );

  return (
    <Select
      disabled={disabled || options.length === 0}
      items={items}
      onValueChange={handleValueChange}
      value={value}
    >
      <SelectTrigger
        aria-label={label}
        className={cn("bg-card max-w-64", settingsSelectClassName, className)}
        size="sm"
      >
        <SelectValue />
      </SelectTrigger>
      {/* As wide as the longest name, so a name longer than the chosen one fits. */}
      <SelectContent className="w-auto min-w-(--anchor-width)">
        <SelectGroup>
          {options.map((option) => (
            <SelectItem
              disabled={option.disabled}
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
