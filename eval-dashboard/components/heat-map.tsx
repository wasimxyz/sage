import { RowChart } from "@/components/charts/row-chart";
import { Panel } from "@/components/panel";
import { formatRate } from "@/lib/reports/format.ts";
import { failuresHref, tabOfCheck } from "@/lib/reports/setup-view.ts";
import {
  type HeatCell,
  type HeatMap,
  setupHref,
} from "@/lib/reports/sweep-view.ts";
import { cn } from "@/lib/utils";

const levelClass = [
  "bg-heat-0",
  "bg-heat-1",
  "bg-heat-2",
  "bg-heat-3",
  "bg-heat-4",
  "bg-heat-5",
  "bg-heat-6",
] as const;

/** The width of the setup names, so the column heads line up with the cells. */
const labelWidth = 250;
const columns = { label: labelWidth, right: 0, rightStrong: 0 };

const tip =
  "How often each setup failed each counted check. Darker means more failures. Hover a row for each share. A cell with failures opens the setup's list of them.";

function Legend() {
  return (
    <div
      aria-hidden="true"
      className="text-muted-foreground flex items-center gap-1 text-[11px]"
    >
      0%
      {levelClass.map((className) => (
        <span
          className={cn("h-3 w-[22px] rounded-[2px]", className)}
          key={className}
        />
      ))}
      60%+
    </div>
  );
}

function cellTitle(label: string, cell: HeatCell): string {
  if (cell.rate === null) {
    return `${label}: not graded for this setup`;
  }
  return `${label}: ${formatRate(cell.rate)} failed (${cell.failures} of ${cell.graded})`;
}

/** The top setups against the counted checks that applied: darker is more failures. */
export function HeatMapPanel({
  heat,
  sweepId,
}: {
  heat: HeatMap;
  sweepId: string;
}) {
  const shown = heat.rows.length;
  return (
    <Panel
      right={heat.columns.length === 0 ? undefined : <Legend />}
      tip={{ content: tip, label: "How to read the heat map" }}
      title={`Where the top ${shown} fail`}
    >
      {heat.columns.length === 0 ? (
        <p className="text-muted-foreground text-[13px]">
          No counted check was graded for these setups.
        </p>
      ) : (
        <div className="relative overflow-x-auto">
          <div style={{ minWidth: labelWidth + heat.columns.length * 72 }}>
            <div
              aria-hidden="true"
              className="text-muted-foreground mb-1 grid items-end gap-[3px] text-[11px] leading-tight"
              style={{
                gridTemplateColumns: `${labelWidth}px repeat(${heat.columns.length}, minmax(0, 1fr))`,
              }}
            >
              <span />
              {heat.columns.map((column) => (
                <span className="flex min-h-[30px] items-end" key={column.id}>
                  {column.label}
                </span>
              ))}
            </div>
            <RowChart
              ariaLabel="How often each of the top setups failed each counted check"
              barSize={24}
              domain={[0, 1]}
              narrow={columns}
              rows={heat.rows.map((row) => {
                const page = setupHref(sweepId, row.setupId);
                return {
                  href: page,
                  key: row.setupId,
                  label: `${row.rank}  ${row.label}`,
                  mark: {
                    cells: row.cells.map((cell, index) => {
                      const column = heat.columns[index];
                      return {
                        fill:
                          cell.rate === null
                            ? "var(--line)"
                            : `var(--heat-${cell.level})`,
                        href:
                          cell.failures > 0 && column !== undefined
                            ? failuresHref(page, {
                                check: column.id,
                                tab: tabOfCheck(column.id),
                              })
                            : undefined,
                        title: cellTitle(column?.label ?? "", cell),
                      };
                    }),
                    kind: "cells",
                  },
                  tip: {
                    lines: row.cells.map((cell, index) =>
                      cellTitle(heat.columns[index]?.label ?? "", cell)
                    ),
                    title: `#${row.rank} ${row.label}`,
                  },
                };
              })}
              track="transparent"
              wide={columns}
            />
          </div>
        </div>
      )}
    </Panel>
  );
}
