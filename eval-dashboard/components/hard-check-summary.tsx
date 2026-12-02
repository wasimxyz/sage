import { InfoTip } from "@/components/info-tip";
import { Meter } from "@/components/meter";
import { Panel } from "@/components/panel";
import type { HardCheckCount } from "@/lib/reports/sweep-view.ts";

/** How many setups of the sweep passed each hard check. */
export function HardCheckSummary({
  counts,
}: {
  counts: readonly HardCheckCount[];
}) {
  const total = counts[0]?.total ?? 0;
  return (
    <Panel
      className="flex-[2_1_340px]"
      tip={{
        content: `Hard checks must pass. A setup fails one when a single reply breaks it, or when its speed or memory is over the limit. The bar shows how many of the ${total} ${total === 1 ? "setup" : "setups"} passed each one.`,
        label: "About hard checks",
      }}
      title="What blocks setups"
    >
      <div className="flex flex-col gap-3.5">
        {counts.map((count) => (
          <div key={count.id}>
            <div className="mb-1.5 flex items-center justify-between gap-3 text-[13px]">
              <span className="flex items-center">
                {count.label}
                <InfoTip label={`About ${count.label}`}>{count.help}</InfoTip>
              </span>
              <span className="text-muted-foreground tabular-nums">
                <b className="text-foreground font-semibold">{count.passed}</b>{" "}
                of {count.total} pass
              </span>
            </div>
            <Meter
              className="bg-fail-soft"
              label={`${count.label}: ${count.passed} of ${count.total} setups pass`}
              max={count.total}
              size="lg"
              tone="pass"
              value={count.passed}
            />
          </div>
        ))}
        <div className="text-faint flex gap-4 text-xs">
          <span className="inline-flex items-center gap-1.5">
            <span className="bg-pass size-2.5 rounded-[3px]" />
            Pass
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="bg-fail-soft size-2.5 rounded-[3px]" />
            Fail
          </span>
        </div>
      </div>
    </Panel>
  );
}
