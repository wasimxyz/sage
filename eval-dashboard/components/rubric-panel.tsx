import { type ChartRow, RowChart } from "@/components/charts/row-chart";
import { Panel } from "@/components/panel";
import { formatScore } from "@/lib/reports/format.ts";
import {
  lowestRubric,
  type RubricDomain,
  type RubricVersus,
} from "@/lib/reports/setup-view.ts";

function tickText(value: number): string {
  return String(Number(value.toFixed(3)));
}

function chartRow(row: RubricVersus): ChartRow {
  const lines = [
    row.mean === null ? "No score" : `This setup ${formatScore(row.mean)}`,
  ];
  if (row.other !== null) {
    lines.push(`Compared with ${formatScore(row.other)}`);
  }
  if (row.hint.length > 0) {
    lines.push(row.hint);
  }
  return {
    key: row.id,
    label: row.label,
    mark: {
      a: row.other,
      b: row.mean,
      dotColor: "var(--series-1)",
      kind: "dumbbell",
      lineColor: "var(--input)",
    },
    right: row.mean === null ? "—" : formatScore(row.mean),
    tip: { lines, title: row.label },
  };
}

function Rows({
  domain,
  rows,
  withTicks,
}: {
  domain: RubricDomain;
  rows: readonly RubricVersus[];
  withTicks: boolean;
}) {
  return (
    <RowChart
      ariaLabel="This setup's mean for each rubric item, against another setup's"
      domain={[domain.min, domain.max]}
      narrow={{ label: 132, right: 44, rightStrong: 40 }}
      rowHeight={32}
      rows={rows.map(chartRow)}
      ticks={
        withTicks
          ? domain.ticks.map((value) => ({ label: tickText(value), value }))
          : undefined
      }
      track="transparent"
      wide={{ label: 162, right: 48, rightStrong: 44 }}
    />
  );
}

function Legend({ against }: { against?: number }) {
  return (
    <div className="text-muted-foreground flex gap-3.5 text-xs">
      <span className="inline-flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="bg-series-1 block size-[9px] rounded-full"
        />
        This setup
      </span>
      {against === undefined ? null : (
        <span className="inline-flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="border-muted-foreground block size-[9px] rounded-full border-2"
          />
          #{against}
        </span>
      )}
    </div>
  );
}

/**
 * The setup's mean for each rubric item as a dot, with another setup's mean as
 * a ring: the best setup, or the second when this one is first.
 */
export function RubricPanel({
  against,
  domain,
  rows,
}: {
  /** The rank of the setup shown as the ring. Missing when no other setup is. */
  against?: number;
  domain: RubricDomain;
  rows: readonly RubricVersus[];
}) {
  const replies = rows.filter((row) => row.scope === "reply");
  const rest = rows.filter((row) => row.scope !== "reply");
  const lowest = lowestRubric(rows);
  return (
    <Panel
      className="flex-[2_1_340px]"
      right={<Legend against={against} />}
      tip={{
        content: `The judge scores each reply from 1 to 5 on nine things, and each conversation on three more. Here the scores are averaged and shown from 0 to 1. Hover a row for what the item means.${against === undefined ? "" : ` The ring is #${against}, ${against === 1 ? "the best setup in the sweep, so the gap shows how far this one has to go" : "the next best setup, so the gap shows how far ahead this one is"}.`}`,
        label: "About rubric scores",
      }}
      title="Rubric scores"
    >
      {rows.length === 0 ? (
        <p className="text-muted-foreground text-[13px]">
          The judge gave no rubric score to this setup.
        </p>
      ) : (
        <>
          <Rows domain={domain} rows={replies} withTicks={rest.length === 0} />
          {rest.length > 0 ? (
            <>
              <h3 className="text-muted-foreground mt-2 mb-0.5 text-xs font-semibold">
                Scored on whole conversations
              </h3>
              <Rows domain={domain} rows={rest} withTicks />
            </>
          ) : null}
          {lowest.length === 0 ? null : (
            <p className="text-muted-foreground mt-3 text-xs">
              Lowest: {lowest.map((row) => row.label).join(" and ")}.
            </p>
          )}
        </>
      )}
    </Panel>
  );
}
