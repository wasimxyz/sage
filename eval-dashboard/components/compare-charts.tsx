import { DivergingBar } from "@/components/diverging-bar";
import { Dumbbell } from "@/components/dumbbell";
import { Panel } from "@/components/panel";
import type {
  ChangeGroup,
  ChangeRow,
  RubricDelta,
} from "@/lib/reports/compare.ts";
import { formatScore } from "@/lib/reports/format.ts";
import type { RubricDomain } from "@/lib/reports/setup-view.ts";
import { cn } from "@/lib/utils";

const rowGrid =
  "grid grid-cols-[minmax(0,120px)_minmax(0,1fr)_56px] items-center gap-3 sm:grid-cols-[180px_minmax(0,1fr)_62px]";

function ChangeBarRow({ range, row }: { range: number; row: ChangeRow }) {
  const delta = row.delta ?? 0;
  let tone = "text-muted-foreground";
  if (row.points !== "0.0" && row.points !== "—") {
    tone = delta < 0 ? "text-better-text" : "text-fail";
  }
  return (
    <div className={cn(rowGrid, "h-[26px] text-[13px]")} title={row.title}>
      <span className="truncate">{row.label}</span>
      {row.delta === null ? (
        <span aria-hidden="true" />
      ) : (
        <DivergingBar label={row.title} range={range} value={row.delta} />
      )}
      <span className={cn("text-right font-semibold tabular-nums", tone)}>
        {row.points}
      </span>
    </div>
  );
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
  const points = Math.round(range * 100);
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
        <>
          {groups.map((group) => (
            <div className="mt-3" key={group.name}>
              <h3 className="text-muted-foreground mb-0.5 text-xs font-semibold">
                {group.name}
              </h3>
              {group.rows.map((row) => (
                <ChangeBarRow key={row.id} range={range} row={row} />
              ))}
            </div>
          ))}
          <div
            aria-hidden="true"
            className={cn(rowGrid, "text-faint mt-1 text-[11px]")}
          >
            <span />
            <span className="flex justify-between">
              <span>−{points}</span>
              <span>0</span>
              <span>+{points}</span>
            </span>
            <span />
          </div>
        </>
      )}
    </Panel>
  );
}

const rubricGrid =
  "grid grid-cols-[minmax(0,110px)_minmax(0,1fr)_46px] items-center gap-2.5 sm:grid-cols-[136px_minmax(0,1fr)_46px]";

function changeText(delta: number | null): string {
  if (delta === null) {
    return "—";
  }
  if (Math.abs(delta) < 0.005) {
    return "0.00";
  }
  return `${delta < 0 ? "−" : "+"}${Math.abs(delta).toFixed(2)}`;
}

function RubricRow({
  domain,
  row,
}: {
  domain: RubricDomain;
  row: RubricDelta;
}) {
  const title = `${row.label}: A ${formatScore(row.a)}, B ${formatScore(row.b)}`;
  const better = (row.delta ?? 0) >= 0;
  let tone = "text-muted-foreground";
  if (row.delta !== null && Math.abs(row.delta) >= 0.005) {
    tone = better ? "text-better-text" : "text-fail";
  }
  return (
    <div className={cn(rubricGrid, "h-8 text-[13px]")} title={title}>
      <span className="truncate">{row.label}</span>
      {row.b === null ? (
        <span className="text-faint text-xs">No score in B</span>
      ) : (
        <Dumbbell
          dot={row.b}
          dotClassName="bg-foreground"
          label={title}
          max={domain.max}
          min={domain.min}
          ring={row.a}
          tone={better ? "better" : "worse"}
        />
      )}
      <span className={cn("text-right font-semibold tabular-nums", tone)}>
        {changeText(row.delta)}
      </span>
    </div>
  );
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
          {replies.map((row) => (
            <RubricRow domain={domain} key={row.id} row={row} />
          ))}
          {rest.length > 0 ? (
            <>
              <h3 className="text-muted-foreground mt-2 mb-0.5 text-xs font-semibold">
                Scored on whole conversations
              </h3>
              {rest.map((row) => (
                <RubricRow domain={domain} key={row.id} row={row} />
              ))}
            </>
          ) : null}
          <div
            aria-hidden="true"
            className={cn(rubricGrid, "text-faint text-[11px]")}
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
      )}
    </Panel>
  );
}
