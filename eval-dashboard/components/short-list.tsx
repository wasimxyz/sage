"use client";

import { type ReactNode, useCallback, useState } from "react";

import { Button } from "@/components/ui/button";

/** The first rows of a long list, and the button that shows the rest. The button is null when every row fits. */
export function useShortList<Row>(
  rows: readonly Row[],
  limit: number,
  less = `Show first ${limit}`
): { button: ReactNode; shown: readonly Row[] } {
  const [all, setAll] = useState(false);
  const handleToggle = useCallback(() => setAll((current) => !current), []);
  if (rows.length <= limit) {
    return { button: null, shown: rows };
  }
  return {
    button: (
      <Button className="self-start" onClick={handleToggle} variant="outline">
        {all ? less : `Show all ${rows.length}`}
      </Button>
    ),
    shown: all ? rows : rows.slice(0, limit),
  };
}

/** A list that starts with its first rows. Each row is a list item with a key. */
export function ShortList({
  limit,
  rows,
}: {
  limit: number;
  rows: readonly ReactNode[];
}) {
  const { button, shown } = useShortList(rows, limit);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <ul>{shown}</ul>
      {button}
    </div>
  );
}
