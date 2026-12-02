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

const levelClass = [
  "bg-heat-0",
  "bg-heat-1",
  "bg-heat-2",
  "bg-heat-3",
  "bg-heat-4",
  "bg-heat-5",
  "bg-heat-6",
] as const;

const tip =
  "How often each setup failed each counted check. Darker means more failures. Hover a cell for the exact share. A cell with failures opens the setup's list of them.";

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
          <table
            className="w-full border-separate border-spacing-[3px]"
            style={{ minWidth: 260 + heat.columns.length * 72 }}
          >
            <thead>
              <tr>
                <th className="w-[250px] max-w-[250px]" scope="col">
                  <span className="sr-only">Setup</span>
                </th>
                {heat.columns.map((column) => (
                  <th
                    className="text-muted-foreground min-w-14 align-bottom text-[11px] leading-tight font-normal"
                    key={column.id}
                    scope="col"
                  >
                    <span className="flex min-h-[30px] items-end text-left">
                      {column.label}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {heat.rows.map((row) => (
                <tr key={row.setupId}>
                  <th
                    className="max-w-[250px] truncate pr-2 text-left text-xs font-normal"
                    scope="row"
                  >
                    <Link
                      className="hover:text-ring"
                      href={setupHref(sweepId, row.setupId)}
                    >
                      <span className="text-faint tabular-nums">
                        {row.rank}
                      </span>
                      &nbsp; {row.label}
                    </Link>
                  </th>
                  {row.cells.map((cell, index) => {
                    const column = heat.columns[index];
                    const title = cellTitle(column?.label ?? "", cell);
                    const swatch = cn(
                      "block h-6 rounded-[3px]",
                      cell.rate === null
                        ? "border-line border border-dashed"
                        : levelClass[cell.level]
                    );
                    return (
                      <td className="p-0" key={column?.id ?? index}>
                        {cell.failures > 0 && column !== undefined ? (
                          <Link
                            className={cn(
                              swatch,
                              "hover:ring-foreground/40 hover:ring-2"
                            )}
                            href={failuresHref(
                              setupHref(sweepId, row.setupId),
                              {
                                check: column.id,
                                tab: tabOfCheck(column.id),
                              }
                            )}
                            title={title}
                          >
                            <span className="sr-only">{title}</span>
                          </Link>
                        ) : (
                          <span className={swatch} title={title}>
                            <span className="sr-only">{title}</span>
                          </span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
