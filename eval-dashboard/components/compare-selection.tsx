"use client";

import Link from "next/link";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { compareHref } from "@/lib/reports/sweep-view.ts";

// Two ticks in the ranking pick the setups "Compare selected" opens. The
// header's button and the table's checkboxes share the choice here.

interface Selection {
  selected: readonly string[];
  sweepId: string;
  toggle: (setupId: string) => void;
}

const SelectionContext = createContext<Selection | null>(null);

function useSelection(): Selection {
  const selection = useContext(SelectionContext);
  if (selection === null) {
    throw new Error("Compare selection parts need a CompareSelectionProvider.");
  }
  return selection;
}

const most = 2;

export function CompareSelectionProvider({
  children,
  initial,
  order,
  sweepId,
}: {
  children: ReactNode;
  /** The setups ticked at the start. */
  initial: readonly string[];
  /** The setup ids in ranking order, so the better one is A. */
  order: readonly string[];
  sweepId: string;
}) {
  const [picked, setPicked] = useState<readonly string[]>(initial);
  const toggle = useCallback((setupId: string) => {
    setPicked((current) => {
      if (current.includes(setupId)) {
        return current.filter((id) => id !== setupId);
      }
      // A third tick drops the oldest, so two are always ready to compare.
      return [...current, setupId].slice(-most);
    });
  }, []);
  const selected = useMemo(
    () => [...picked].sort((a, b) => order.indexOf(a) - order.indexOf(b)),
    [order, picked]
  );
  const value = useMemo(
    () => ({ selected, sweepId, toggle }),
    [selected, sweepId, toggle]
  );
  return (
    <SelectionContext.Provider value={value}>
      {children}
    </SelectionContext.Provider>
  );
}

function hint(count: number): string {
  if (count === 0) {
    return "Tick two setups to compare";
  }
  return count === 1 ? "1 selected, tick one more" : "2 selected";
}

const buttonClass = "h-10 rounded-lg px-4 text-sm font-semibold";

/** The header's "Compare selected": a link to the compare page once two setups are ticked. */
export function CompareSelectedButton() {
  const { selected, sweepId } = useSelection();
  const [a, b] = selected;
  return (
    <div className="flex items-center gap-2">
      <span aria-live="polite" className="text-muted-foreground text-[13px]">
        {hint(selected.length)}
      </span>
      {a !== undefined && b !== undefined ? (
        <Button
          className={buttonClass}
          nativeButton={false}
          render={<Link href={compareHref(sweepId, a, b)} />}
          size="lg"
        >
          Compare selected
        </Button>
      ) : (
        <Button className={buttonClass} disabled>
          Compare selected
        </Button>
      )}
    </div>
  );
}

/** A tick in a ranking row. */
export function SelectSetup({
  rank,
  setupId,
}: {
  rank: number;
  setupId: string;
}) {
  const { selected, toggle } = useSelection();
  const handleCheckedChange = useCallback(() => {
    toggle(setupId);
  }, [setupId, toggle]);
  return (
    <Checkbox
      aria-label={`Select #${rank} to compare`}
      checked={selected.includes(setupId)}
      onCheckedChange={handleCheckedChange}
    />
  );
}
