import Link from "next/link";
import type { ReactNode } from "react";

import { InfoTip } from "@/components/info-tip";
import { Meter } from "@/components/meter";
import { Panel } from "@/components/panel";
import { formatRate } from "@/lib/reports/format.ts";
import {
  type CheckRateGroup,
  type CheckRateRow,
  failuresHref,
  tabOfCheck,
} from "@/lib/reports/setup-view.ts";
import { cn } from "@/lib/utils";

const tip =
  "The bar is how often this setup failed each check. The dark tick is the middle value across the setups in the sweep, so a bar past its tick is worse than usual. Click a row to list those failures below.";

const rowClass =
  "grid h-7 grid-cols-[minmax(0,120px)_minmax(0,1fr)_52px_56px] items-center gap-3 rounded-md px-1.5 text-[13px] sm:grid-cols-[190px_minmax(0,1fr)_64px_70px]";

function Row({ href, row }: { href: string | undefined; row: CheckRateRow }) {
  const body: ReactNode = (
    <>
      <span className="truncate" title={row.label}>
        {row.label}
      </span>
      {row.rate === null ? (
        <span className="text-faint text-xs">Did not apply</span>
      ) : (
        <Meter
          label={`${row.label}: ${formatRate(row.rate)} failed${row.median === undefined ? "" : `, sweep median ${formatRate(row.median)}`}`}
          size="lg"
          tick={row.median}
          tone="bar"
          value={row.rate}
        />
      )}
      <span className="text-right font-semibold tabular-nums">
        {row.rate === null ? "—" : formatRate(row.rate)}
      </span>
      <span className="text-faint text-right text-xs tabular-nums">
        {row.failures} of {row.graded}
      </span>
    </>
  );
  return href === undefined ? (
    <div className={rowClass}>{body}</div>
  ) : (
    <Link className={cn(rowClass, "hover:bg-row-hover")} href={href}>
      {body}
    </Link>
  );
}

function Legend() {
  return (
    <div className="text-muted-foreground flex gap-3.5 text-xs">
      <span className="inline-flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="bg-bar block h-2 w-3.5 rounded-[2px]"
        />
        This setup
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="bg-foreground block h-3 w-[3px] rounded-[1px]"
        />
        Sweep median
      </span>
    </div>
  );
}

/** How often the setup failed each check, against the middle value of the sweep. A row with failures lists them below. */
export function CheckRatePanel({
  groups,
  setupPage,
}: {
  groups: readonly CheckRateGroup[];
  setupPage: string;
}) {
  return (
    <Panel
      className="flex-[3_1_560px]"
      right={<Legend />}
      tip={{ content: tip, label: "How to read this chart" }}
      title="Failure rate by check"
    >
      {groups.length === 0 ? (
        <p className="text-muted-foreground text-[13px]">
          No counted, search, or slip check was graded for this setup.
        </p>
      ) : (
        groups.map((group) => (
          <div className="mt-3.5 first:mt-0" key={group.id}>
            <div className="text-muted-foreground mb-1 flex items-center text-xs font-semibold">
              <h3>{group.name}</h3>
              <InfoTip label={`About ${group.name}`}>{group.help}</InfoTip>
            </div>
            {group.rows.map((row) => (
              <Row
                href={
                  row.failures > 0
                    ? failuresHref(setupPage, {
                        check: row.id,
                        tab: tabOfCheck(row.id),
                      })
                    : undefined
                }
                key={row.id}
                row={row}
              />
            ))}
          </div>
        ))
      )}
    </Panel>
  );
}
