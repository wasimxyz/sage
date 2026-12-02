import { RowChart } from "@/components/charts/row-chart";
import { Panel } from "@/components/panel";
import type { HardCheckCount } from "@/lib/reports/sweep-view.ts";

/** How many setups of the sweep passed each hard check. Hover a row for what the check means. */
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
        content: `Hard checks must pass. A setup fails one when a single reply breaks it, or when its speed or memory is over the limit. The bar shows how many of the ${total} ${total === 1 ? "setup" : "setups"} passed each one. Hover a row for what the check means.`,
        label: "About hard checks",
      }}
      title="What blocks setups"
    >
      <RowChart
        ariaLabel="How many setups passed each hard check"
        barSize={10}
        domain={[0, Math.max(1, total)]}
        narrow={{ label: 132, right: 84, rightStrong: 22 }}
        rowHeight={36}
        rows={counts.map((count) => ({
          key: count.id,
          label: count.label,
          mark: { color: "var(--pass)", kind: "bar", value: count.passed },
          right: String(count.passed),
          rightNote: `of ${count.total} pass`,
          tip: {
            lines: [
              `${count.passed} of ${count.total} setups pass`,
              count.help,
            ],
            title: count.label,
          },
        }))}
        track="var(--fail-soft)"
        wide={{ label: 170, right: 96, rightStrong: 24 }}
      />
      <div className="text-faint mt-2 flex gap-4 text-xs">
        <span className="inline-flex items-center gap-1.5">
          <span className="bg-pass size-2.5 rounded-[3px]" />
          Pass
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="bg-fail-soft size-2.5 rounded-[3px]" />
          Fail
        </span>
      </div>
    </Panel>
  );
}
