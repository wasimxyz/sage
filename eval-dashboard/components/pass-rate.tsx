import { RowBar } from "@/components/row-bar";
import { passRate } from "@/lib/reports/format.ts";

/** The share of a run's tests that passed, as a whole percent and a bar. */
export function PassRate({ passed, total }: { passed: number; total: number }) {
  if (total === 0) {
    return <span className="text-muted-foreground">No tests</span>;
  }
  const rate = passRate(passed, total);
  return (
    <span className="flex items-center gap-2">
      <span className="w-12 flex-none text-right tabular-nums">{rate}%</span>
      <RowBar className="max-w-40" max={100} value={rate} />
    </span>
  );
}
