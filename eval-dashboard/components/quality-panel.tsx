"use client";

import { useCallback, useState } from "react";

import { Panel } from "@/components/panel";
import { RowBar } from "@/components/row-bar";
import { Button } from "@/components/ui/button";
import { formatScore } from "@/lib/reports/format.ts";
import type { ScoreRow } from "@/lib/reports/setup-view.ts";

/** How many rows show before "Show all". */
const shortList = 5;

/**
 * A list of quality scores as bars from 0 to 1, the lowest first. It starts with
 * the lowest five. A card with no score is not shown.
 */
export function QualityPanel({
  note,
  rows,
  title,
}: {
  /** A line under the list. */
  note?: string;
  /** The scores, the lowest first. */
  rows: readonly ScoreRow[];
  title: string;
}) {
  const [all, setAll] = useState(false);
  const handleToggle = useCallback(() => setAll((current) => !current), []);
  if (rows.length === 0) {
    return null;
  }
  return (
    <Panel title={title}>
      <ul>
        {(all ? rows : rows.slice(0, shortList)).map((row) => (
          <li className="flex h-8 items-center gap-2" key={row.key}>
            <span
              className="w-32 flex-none truncate"
              title={
                row.hint === undefined || row.hint.length === 0
                  ? row.label
                  : `${row.label}. ${row.hint}`
              }
            >
              {row.label}
            </span>
            <RowBar tick={row.tick} value={row.score} />
            <span className="w-10 flex-none text-right tabular-nums">
              {formatScore(row.score)}
            </span>
          </li>
        ))}
      </ul>
      {rows.length > shortList ? (
        <Button className="self-start" onClick={handleToggle} variant="outline">
          {all ? `Show lowest ${shortList}` : `Show all ${rows.length}`}
        </Button>
      ) : null}
      {note === undefined ? null : (
        <p className="text-muted-foreground text-xs">{note}</p>
      )}
    </Panel>
  );
}
