import { Dumbbell } from "@/components/dumbbell";
import { InfoTip } from "@/components/info-tip";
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

function Row({ domain, row }: { domain: RubricDomain; row: RubricVersus }) {
  return (
    <div className="grid h-8 grid-cols-[minmax(0,150px)_minmax(0,1fr)_40px] items-center gap-2.5 text-[13px] sm:grid-cols-[162px_minmax(0,1fr)_40px]">
      <span className="flex items-center">
        <span className="truncate">{row.label}</span>
        {row.hint.length > 0 ? (
          <InfoTip label={`About ${row.label}`}>{row.hint}</InfoTip>
        ) : null}
      </span>
      {row.mean === null ? (
        <span className="text-faint text-xs">No score</span>
      ) : (
        <Dumbbell
          dot={row.mean}
          label={`${row.label}: ${formatScore(row.mean)}${row.other === null ? "" : `, compared with ${formatScore(row.other)}`}`}
          max={domain.max}
          min={domain.min}
          ring={row.other}
        />
      )}
      <span className="text-right font-semibold tabular-nums">
        {formatScore(row.mean)}
      </span>
    </div>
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
        content: `The judge scores each reply from 1 to 5 on nine things, and each conversation on three more. Here the scores are averaged and shown from 0 to 1.${against === undefined ? "" : ` The ring is #${against}, ${against === 1 ? "the best setup in the sweep, so the gap shows how far this one has to go" : "the next best setup, so the gap shows how far ahead this one is"}.`}`,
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
          <div>
            {replies.map((row) => (
              <Row domain={domain} key={row.id} row={row} />
            ))}
            {rest.length > 0 ? (
              <>
                <h3 className="text-muted-foreground mt-2 mb-0.5 text-xs font-semibold">
                  Scored on whole conversations
                </h3>
                {rest.map((row) => (
                  <Row domain={domain} key={row.id} row={row} />
                ))}
              </>
            ) : null}
            <div
              aria-hidden="true"
              className="text-faint grid grid-cols-[minmax(0,150px)_minmax(0,1fr)_40px] gap-2.5 text-[11px] sm:grid-cols-[162px_minmax(0,1fr)_40px]"
            >
              <span />
              <span className="mx-1.5 flex justify-between">
                {domain.ticks.map((tick) => (
                  <span key={tick}>{tickText(tick)}</span>
                ))}
              </span>
              <span />
            </div>
          </div>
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
