"use client";

import { useRouter } from "next/navigation";
import { type ChangeEvent, useCallback } from "react";

import { NativeSelect } from "@/components/ui/native-select";
import {
  type PickerChange,
  type PickerState,
  pickerHref,
  type SetupChoice,
  type SweepChoice,
} from "@/lib/reports/compare.ts";
import { cn } from "@/lib/utils";

/** What one side of the picker shows: the sweep it is in and the setups of that sweep it can take. */
export interface PickerSide {
  setups: readonly SetupChoice[];
  sweepId: string;
}

const selectClass =
  "bg-card text-foreground dark:bg-card h-9 rounded-lg px-2.5 text-[13px] font-medium";

function Side({
  letter,
  onChange,
  setupId,
  side,
  sweeps,
}: {
  letter: "A" | "B";
  onChange: (change: PickerChange) => void;
  setupId: string | undefined;
  side: PickerSide;
  sweeps: readonly SweepChoice[];
}) {
  const key = letter.toLowerCase() as "a" | "b";
  const handleSweep = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) =>
      onChange({ kind: "sweep", side: key, value: event.target.value }),
    [key, onChange]
  );
  const handleSetup = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) =>
      onChange({ kind: "setup", side: key, value: event.target.value }),
    [key, onChange]
  );
  const options = sweeps.some((sweep) => sweep.id === side.sweepId)
    ? sweeps
    : [{ id: side.sweepId, label: side.sweepId, setupIds: [] }, ...sweeps];
  return (
    <div className="bg-card flex min-w-0 flex-[1_1_420px] flex-wrap items-center gap-2.5 rounded-xl border px-3 py-2.5">
      <span
        className={cn(
          "inline-flex size-[26px] flex-none items-center justify-center rounded-[7px] font-bold",
          letter === "A" ? "bg-muted" : "bg-primary text-primary-foreground"
        )}
      >
        {letter}
      </span>
      <NativeSelect
        aria-label={`Sweep ${letter}`}
        className={cn(selectClass, "w-auto max-w-full")}
        onChange={handleSweep}
        value={side.sweepId}
      >
        {options.map((sweep) => (
          <option key={sweep.id} value={sweep.id}>
            {sweep.label}
          </option>
        ))}
      </NativeSelect>
      <NativeSelect
        aria-label={`Setup ${letter}`}
        className={cn(selectClass, "min-w-0 flex-1")}
        onChange={handleSetup}
        value={setupId ?? ""}
      >
        <option value="">Choose a setup</option>
        {side.setups.map((setup) => (
          <option key={setup.id} value={setup.id}>
            {setup.label}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}

/**
 * Picks the two setups: a sweep and a setup for each side. Each change opens
 * the page again with the new choice in the address. A's sweep is the route, so
 * changing it opens that sweep's compare page.
 */
export function ComparePicker({
  sides,
  state,
  sweeps,
}: {
  sides: { a: PickerSide; b: PickerSide };
  state: PickerState;
  sweeps: readonly SweepChoice[];
}) {
  const router = useRouter();
  const handleChange = useCallback(
    (change: PickerChange) => {
      router.push(pickerHref(state, change, sweeps));
    },
    [router, state, sweeps]
  );
  return (
    <div className="flex flex-wrap gap-3">
      <Side
        letter="A"
        onChange={handleChange}
        setupId={state.a}
        side={sides.a}
        sweeps={sweeps}
      />
      <Side
        letter="B"
        onChange={handleChange}
        setupId={state.b}
        side={sides.b}
        sweeps={sweeps}
      />
    </div>
  );
}
