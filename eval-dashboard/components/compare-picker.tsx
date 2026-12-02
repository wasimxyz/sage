"use client";

import { useRouter } from "next/navigation";
import { useCallback } from "react";

import { ChoiceSelect } from "@/components/choice-select";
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
    (value: string) => onChange({ kind: "sweep", side: key, value }),
    [key, onChange]
  );
  const handleSetup = useCallback(
    (value: string) => onChange({ kind: "setup", side: key, value }),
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
      <ChoiceSelect
        label={`Sweep ${letter}`}
        onValueChange={handleSweep}
        options={options.map((sweep) => ({
          label: sweep.label,
          value: sweep.id,
        }))}
        value={side.sweepId}
      />
      <ChoiceSelect
        className="flex-1"
        label={`Setup ${letter}`}
        onValueChange={handleSetup}
        options={[
          { label: "Choose a setup", value: "" },
          ...side.setups.map((setup) => ({
            label: setup.label,
            value: setup.id,
          })),
        ]}
        value={setupId ?? ""}
      />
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
