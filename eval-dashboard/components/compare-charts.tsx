import { type ChartRow, RowChart } from "@/components/charts/row-chart";
import { Panel } from "@/components/panel";
import type {
  ChangeGroup,
  ChangeRow,
  RubricDelta,
} from "@/lib/reports/compare.ts";
import { formatScore } from "@/lib/reports/format.ts";
import type { RubricDomain } from "@/lib/reports/setup-view.ts";

function pointsColor(row: ChangeRow): string {
  if (row.points === "0.0" || row.points === "—") {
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
    <div className="text-muted-foreground flex gap-3.5 text-xs">
      <span className="inline-flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="bg-better block h-2 w-3 rounded-[2px]"
        />
        B fails less
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="bg-worse block h-2 w-3 rounded-[2px]"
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
}: {
  groups: readonly ChangeGroup[];
  /** The largest change the bars show, as a share. */
  range: number;
  sentence: string;
}) {
  return (
    <Panel
      className="flex-[3_1_560px]"
      right={<Legend />}
      tip={{
        content:
          "How much more or less often B failed each check than A, in percentage points. Bars to the left mean B fails less. Bars to the right mean B fails more. Hover a bar for both rates.",
        label: "How to read this chart",
      }}
      title="Change in failure rate"
    >
      <p className="bg-tier-counted-soft text-tier-counted mb-0.5 rounded-lg px-3 py-2 text-[13px]">
        {sentence}
      </p>
      {groups.length === 0 ? (
        <p className="text-muted-foreground mt-3 text-[13px]">
          No check was graded on both sides.
        </p>
      ) : (
        groups.map((group, index) => (
          <div className="mt-3" key={group.name}>
            <h3 className="text-muted-foreground mb-0.5 text-xs font-semibold">
              {group.name}
            </h3>
            <RowChart
              ariaLabel={`${group.name}: how much more or less often B failed each check than A`}
              barSize={14}
              domain={[-range, range]}
              narrow={{ label: 120, right: 56, rightStrong: 52 }}
              rowHeight={26}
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
              wide={{ label: 180, right: 62, rightStrong: 58 }}
              zero
            />
          </div>
        ))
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
    <div className="text-muted-foreground flex gap-3 text-xs">
      <span className="inline-flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="border-muted-foreground block size-2.5 rounded-full border-2"
        />
        A
      </span>
      <span className="inline-flex items-center gap-1.5">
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
  domain: RubricDomain;
  rows: readonly RubricDelta[];
  withTicks: boolean;
}) {
  return (
    <RowChart
      ariaLabel="Each rubric item's mean in A as a ring and in B as a dot"
      domain={[domain.min, domain.max]}
      narrow={{ label: 110, right: 50, rightStrong: 46 }}
      rowHeight={32}
      rows={rows.map(rubricRow)}
      ticks={
        withTicks
          ? domain.ticks.map((value) => ({ label: tickText(value), value }))
          : undefined
      }
      track="transparent"
      wide={{ label: 136, right: 50, rightStrong: 46 }}
    />
  );
}

/** Each rubric item's mean in A as a ring and in B as a dot. A blue line means B scored higher, a red one lower. */
export function RubricChangePanel({
  domain,
  rows,
}: {
  domain: RubricDomain;
  rows: readonly RubricDelta[];
}) {
  const replies = rows.filter((row) => row.scope === "reply");
  const rest = rows.filter((row) => row.scope !== "reply");
  return (
    <Panel
      className="flex-[2_1_340px]"
      right={<RubricLegend />}
      tip={{
        content:
          "The ring is A and the dot is B, for each rubric item from 0 to 1. A blue line means B scored higher. A red line means B scored lower.",
        label: "About this chart",
      }}
      title="Rubric, A to B"
    >
      {rows.length === 0 ? (
        <p className="text-muted-foreground text-[13px]">
          The judge gave no rubric score to either setup.
        </p>
      ) : (
        <div className="mt-3.5">
          <RubricRows
            domain={domain}
            rows={replies}
            withTicks={rest.length === 0}
          />
          {rest.length > 0 ? (
            <>
              <h3 className="text-muted-foreground mt-2 mb-0.5 text-xs font-semibold">
                Scored on whole conversations
              </h3>
              <RubricRows domain={domain} rows={rest} withTicks />
            </>
          ) : null}
        </div>
      )}
    </Panel>
  );
}
