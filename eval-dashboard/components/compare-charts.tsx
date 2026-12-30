import { type ChartRow, RowChart } from "@/components/charts/row-chart";
import { Panel } from "@/components/panel";
import type {
  ChangeGroup,
  ChangeRow,
  RubricDelta,
} from "@/lib/reports/compare.ts";
import { formatScore } from "@/lib/reports/format.ts";
import type { ScoreDomain } from "@/lib/reports/setup-view.ts";

function pointsColor(row: ChangeRow): string {
  if (row.points === "—") {
    return "var(--muted-foreground)";
  }
  return (row.delta ?? 0) < 0 ? "var(--better-text)" : "var(--fail)";
}

function changeRow(row: ChangeRow): ChartRow {
  const delta = row.delta ?? 0;
  return {
    key: row.id,
    label: row.label,
    mark: {
      color: delta < 0 ? "var(--better)" : "var(--worse)",
      kind: "diverging",
      value: row.delta,
    },
    right: row.points,
    rightColor: pointsColor(row),
    tip: { lines: [row.title], title: row.label },
  };
}

function Legend() {
  return (
    <div className="text-muted-foreground flex gap-4 text-sm">
      <span className="inline-flex items-center gap-1">
        <span
          aria-hidden="true"
          className="bg-better block h-2 w-3 rounded-sm"
        />
        B fails less
      </span>
      <span className="inline-flex items-center gap-1">
        <span
          aria-hidden="true"
          className="bg-worse block h-2 w-3 rounded-sm"
        />
        B fails more
      </span>
    </div>
  );
}

/** How much more or less often B failed each check than A, in points, as bars from a centre line. */
export function FailureChangePanel({
  groups,
  range,
  sentence,
  unchanged,
}: {
  groups: readonly ChangeGroup[];
  /** The largest change the bars show, as a share. */
  range: number;
  sentence: string;
  /** The names of the checks that did not change. */
  unchanged: readonly string[];
}) {
  if (groups.length === 0 && unchanged.length === 0) {
    return null;
  }
  return (
    <Panel note="In points" right={<Legend />} title="Change in failure rate">
      <p>{sentence}</p>
      {groups.map((group, index) => (
        <div className="flex flex-col gap-1" key={group.name}>
          <h3 className="text-muted-foreground text-sm font-semibold">
            {group.name}
          </h3>
          <RowChart
            ariaLabel={`${group.name}: how much more or less often B failed each check than A`}
            domain={[-range, range]}
            narrow={{ label: 144, right: 64 }}
            rowHeight={28}
            rows={group.rows.map(changeRow)}
            ticks={
              index === groups.length - 1
                ? [
                    { label: `−${Math.round(range * 100)}`, value: -range },
                    { label: "0", value: 0 },
                    { label: `+${Math.round(range * 100)}`, value: range },
                  ]
                : undefined
            }
            track="transparent"
            wide={{ label: 216, right: 64 }}
            zero
          />
        </div>
      ))}
      {unchanged.length === 0 ? null : (
        <p className="text-muted-foreground text-sm">
          No change: {unchanged.join(", ")}.
        </p>
      )}
    </Panel>
  );
}

function changeText(delta: number | null): string {
  if (delta === null) {
    return "—";
  }
  if (Math.abs(delta) < 0.005) {
    return "0.00";
  }
  return `${delta < 0 ? "−" : "+"}${Math.abs(delta).toFixed(2)}`;
}

function rubricRow(row: RubricDelta): ChartRow {
  const better = (row.delta ?? 0) >= 0;
  let color = "var(--muted-foreground)";
  if (row.delta !== null && Math.abs(row.delta) >= 0.005) {
    color = better ? "var(--better-text)" : "var(--fail)";
  }
  return {
    key: row.id,
    label: row.label,
    mark: {
      a: row.a,
      b: row.b,
      dotColor: "var(--foreground)",
      kind: "dumbbell",
      lineColor: better ? "var(--better)" : "var(--worse)",
    },
    right: changeText(row.delta),
    rightColor: color,
    tip: {
      lines: [
        `A ${formatScore(row.a)}`,
        row.b === null ? "No score in B" : `B ${formatScore(row.b)}`,
      ],
      title: row.label,
    },
  };
}

function RubricLegend() {
  return (
    <div className="text-muted-foreground flex gap-3 text-sm">
      <span className="inline-flex items-center gap-1">
        <span
          aria-hidden="true"
          className="border-muted-foreground block size-2.5 rounded-full border-2"
        />
        A
      </span>
      <span className="inline-flex items-center gap-1">
        <span
          aria-hidden="true"
          className="bg-foreground block size-2.5 rounded-full"
        />
        B
      </span>
    </div>
  );
}

function tickText(value: number): string {
  return String(Number(value.toFixed(3)));
}

function RubricRows({
  domain,
  rows,
  withTicks,
}: {
  domain: ScoreDomain;
  rows: readonly RubricDelta[];
  withTicks: boolean;
}) {
  return (
    <RowChart
      ariaLabel="Each rubric item's quality score in A as a ring and in B as a dot"
      domain={[domain.min, domain.max]}
      narrow={{ label: 144, right: 64 }}
      rowHeight={28}
      rows={rows.map(rubricRow)}
      ticks={
        withTicks
          ? domain.ticks.map((value) => ({ label: tickText(value), value }))
          : undefined
      }
      track="transparent"
      wide={{ label: 200, right: 64 }}
    />
  );
}

/** Each rubric item's quality score in A as a ring and in B as a dot. A blue line means B scored higher, a red one lower. */
export function RubricChangePanel({
  domain,
  rows,
}: {
  domain: ScoreDomain;
  rows: readonly RubricDelta[];
}) {
  const replies = rows.filter((row) => row.scope === "reply");
  const rest = rows.filter((row) => row.scope !== "reply");
  if (rows.length === 0) {
    return null;
  }
  return (
    <Panel
      right={<RubricLegend />}
      title="Quality score by rubric item, A to B"
    >
      <div className="flex flex-col gap-4">
        <RubricRows
          domain={domain}
          rows={replies}
          withTicks={rest.length === 0}
        />
        {rest.length > 0 ? (
          <div className="flex flex-col gap-1">
            <h3 className="text-muted-foreground text-sm font-semibold">
              Scored on whole conversations
            </h3>
            <RubricRows domain={domain} rows={rest} withTicks />
          </div>
        ) : null}
      </div>
    </Panel>
  );
}
