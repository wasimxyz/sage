import { type ChartRow, RowChart } from "@/components/charts/row-chart";
import { InfoTip } from "@/components/info-tip";
import { Panel } from "@/components/panel";
import { formatRate } from "@/lib/reports/format.ts";
import {
  type CheckRateGroup,
  type CheckRateRow,
  failuresHref,
  tabOfCheck,
} from "@/lib/reports/setup-view.ts";

const tip =
  "The bar is how often this setup failed each check. The dark tick is the middle value across the setups in the sweep, so a bar past its tick is worse than usual. Click a row to list those failures below.";

function chartRow(row: CheckRateRow, setupPage: string): ChartRow {
  const lines =
    row.rate === null
      ? ["Did not apply"]
      : [`${formatRate(row.rate)} failed, ${row.failures} of ${row.graded}`];
  if (row.median !== undefined) {
    lines.push(`Sweep median ${formatRate(row.median)}`);
  }
  return {
    href:
      row.failures > 0
        ? failuresHref(setupPage, { check: row.id, tab: tabOfCheck(row.id) })
        : undefined,
    key: row.id,
    label: row.label,
    mark: {
      color: "var(--bar)",
      kind: "bar",
      tick: row.median,
      value: row.rate,
    },
    right: row.rate === null ? "—" : formatRate(row.rate),
    rightNote:
      row.rate === null ? "Did not apply" : `${row.failures} of ${row.graded}`,
    tip: { lines, title: row.label },
  };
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
            <RowChart
              ariaLabel={`${group.name}: how often this setup failed each check, against the sweep median`}
              domain={[0, 1]}
              rows={group.rows.map((row) => chartRow(row, setupPage))}
            />
          </div>
        ))
      )}
    </Panel>
  );
}
