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

// Two ticks in the ranking pick the setups to compare. The button over the table
// and the table's checkboxes share the choice here.

interface Selection {
  /** The setup ids in ranking order. */
  order: readonly string[];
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
    () => ({ order, selected, sweepId, toggle }),
    [order, selected, sweepId, toggle]
  );
  return (
    <SelectionContext.Provider value={value}>
      {children}
    </SelectionContext.Provider>
  );
}

/** The ranking's compare control: a link to the compare page once two setups are ticked, and what is missing until then. */
export function CompareSelected() {
  const { order, selected, sweepId } = useSelection();
  const [a, b] = selected;
  const rank = (setupId: string) => order.indexOf(setupId) + 1;
  return (
    <div aria-live="polite" className="text-muted-foreground text-sm">
      {a !== undefined && b !== undefined ? (
        <Button
          nativeButton={false}
          render={<Link href={compareHref(sweepId, a, b)} />}
        >
          Compare #{rank(a)} and #{rank(b)}
        </Button>
      ) : (
        <span className="flex h-8 items-center">
          {a === undefined
            ? "Tick two setups to compare"
            : "Tick one more setup to compare"}
        </span>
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
