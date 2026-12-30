"use client";

import { useRouter } from "next/navigation";
import { useCallback } from "react";

import { ChoiceSelect } from "@/components/choice-select";
import { SideMark } from "@/components/side-mark";
import {
  type PickerChange,
  type PickerState,
  pickerHref,
  type SetupChoice,
  type SweepChoice,
} from "@/lib/reports/compare.ts";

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
    <div className="bg-card flex min-w-0 flex-wrap items-center gap-2 rounded-xl border p-4">
      <SideMark letter={letter} />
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
        className="flex-[1_1_200px]"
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
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(480px,100%),1fr))] gap-6">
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
