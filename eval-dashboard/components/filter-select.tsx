import { NativeSelect } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";

export interface FilterOption {
  label: string;
  value: string;
}

/**
 * A native select, 36px high, with its label beside it. Put it in an
 * `AutoSubmitForm`, which sends the choice when it changes. `hideLabel` keeps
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
  return (
    <div
      className={cn(
        "text-muted-foreground flex items-center gap-2 text-[13px]",
        className
      )}
    >
      {hideLabel ? null : <span aria-hidden="true">{label}</span>}
      <NativeSelect
        aria-label={label}
        className="bg-card text-foreground dark:bg-card h-9 w-auto max-w-full min-w-0 rounded-lg px-2.5 text-[13px] font-medium"
        defaultValue={value}
        name={name}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}
