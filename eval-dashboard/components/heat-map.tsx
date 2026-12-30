import Link from "next/link";

import { Panel } from "@/components/panel";
import { formatRate } from "@/lib/reports/format.ts";
import { failuresHref, tabOfCheck } from "@/lib/reports/setup-view.ts";
import {
  type HeatCell,
  type HeatMap,
  setupHref,
} from "@/lib/reports/sweep-view.ts";
import { cn } from "@/lib/utils";

/** The colour of each step, and of the number on it. */
export const levelClass = [
  "bg-heat-0 text-heat-ink-low",
  "bg-heat-1 text-heat-ink-low",
  "bg-heat-2 text-heat-ink-low",
  "bg-heat-3 text-heat-ink-low",
  "bg-heat-4 text-heat-ink-mid",
  "bg-heat-5 text-heat-ink-high",
  "bg-heat-6 text-heat-ink-high",
] as const;

/** What hovering a cell says. */
export function cellTitle(label: string, cell: HeatCell): string {
  if (cell.rate === null) {
    return `${label}: not graded for this setup`;
  }
  return `${label}: ${formatRate(cell.rate)} failed (${cell.failures} of ${cell.graded})`;
}

/** The share as a whole number. Under half a percent still says that something failed. */
function cellText(rate: number, unit: string): string {
  return `${rate < 0.005 ? "<1" : Math.round(rate * 100)}${unit}`;
}

/** One share on its colour, which opens the failures. No failure is an empty cell. */
export function Cell({
  cell,
  href,
  title,
  unit = "%",
}: {
  cell: HeatCell;
  /** The setup's failures of this check. */
  href: string;
  title: string;
  /** What follows the number. Empty when the legend already says it. */
  unit?: "" | "%";
}) {
  const className = cn(
    "flex h-full min-h-7 items-center justify-center rounded-sm text-sm tabular-nums",
    cell.rate === null ? "text-muted-foreground" : levelClass[cell.level]
  );
  if (cell.rate === null) {
    return (
      <span className={className} title={title}>
        —
      </span>
    );
  }
  if (cell.failures === 0) {
    return (
      <span className={className} title={title}>
        <span className="sr-only">0%</span>
      </span>
    );
  }
  return (
    <Link
      className={cn(
        className,
        "focus-visible:ring-ring/50 focus-visible:ring-3"
      )}
      href={href}
      title={title}
    >
      {cellText(cell.rate, unit)}
    </Link>
  );
}

/** The top setups against the counted checks that a setup failed: darker is more failures. */
export function HeatMapPanel({
  heat,
  sweepId,
}: {
  heat: HeatMap;
  sweepId: string;
}) {
  if (heat.columns.length === 0) {
    return null;
  }
  return (
    <Panel title="Where setups fail">
      <div className="relative overflow-x-auto">
        <table
          className="grid w-max gap-1 text-left"
          style={{
            gridTemplateColumns: `240px repeat(${heat.columns.length}, 80px)`,
          }}
        >
          <thead className="contents">
            <tr className="contents">
              <th className="p-0">
                <span className="sr-only">Setup</span>
              </th>
              {heat.columns.map((column) => (
                <th
                  className="text-muted-foreground flex items-end p-0 text-sm font-normal"
                  key={column.id}
                  scope="col"
                >
                  {column.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="contents">
            {heat.rows.map((row) => {
              const page = setupHref(sweepId, row.setupId);
              return (
                <tr className="contents" key={row.setupId}>
                  <th
                    className="flex min-h-7 items-center p-0 pr-2 text-sm font-normal"
                    scope="row"
                  >
                    <Link
                      className="min-w-0 break-words underline-offset-4 hover:underline"
                      href={page}
                    >
                      {row.label}
                    </Link>
                  </th>
                  {heat.columns.map((column, index) => {
                    const cell = row.cells[index];
                    return cell === undefined ? null : (
                      <td className="p-0" key={column.id}>
                        <Cell
                          cell={cell}
                          href={failuresHref(page, {
                            check: column.id,
                            tab: tabOfCheck(column.id),
                          })}
                          title={cellTitle(column.label, cell)}
                        />
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {heat.neverFailed.length === 0 ? null : (
        <p className="text-muted-foreground text-sm">
          Never failed: {heat.neverFailed.join(", ")}.
        </p>
      )}
    </Panel>
  );
}
