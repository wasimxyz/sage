"use client";

import { Bar, BarChart } from "recharts";

import {
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";
import { formatTime } from "@/lib/reports/format.ts";
import type { EvalReport } from "@/lib/reports/types.ts";

const bins = 14;

const chartConfig = {
  count: { color: "var(--muted-foreground)", label: "Passed runs" },
} satisfies ChartConfig;

interface Bin {
  count: number;
  range: string;
}

function binsOf(values: readonly number[]): Bin[] {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const counts = Array.from({ length: bins }, () => 0);
  for (const value of values) {
    const index = Math.min(bins - 1, Math.floor(((value - min) / span) * bins));
    counts[index] = (counts[index] ?? 0) + 1;
  }
  return counts.map((count, index) => ({
    count,
    range: `${formatTime(min + (index / bins) * span)}–${formatTime(min + ((index + 1) / bins) * span)}`,
  }));
}

function Histogram({ values }: { values: readonly number[] }) {
  if (values.length === 0) {
    return <div className="bg-muted h-14 rounded-sm" />;
  }
  return (
    <ChartContainer
      aria-label="Passed eval durations"
      className="aspect-auto h-14 w-full"
      config={chartConfig}
      role="img"
    >
      <BarChart
        barCategoryGap={2}
        data={binsOf(values)}
        margin={{ bottom: 0, left: 0, right: 0, top: 4 }}
      >
        <ChartTooltip
          content={<ChartTooltipContent labelKey="range" nameKey="count" />}
          cursor={false}
        />
        <Bar
          dataKey="count"
          fill="var(--color-count)"
          isAnimationActive={false}
          radius={1}
        />
      </BarChart>
    </ChartContainer>
  );
}

export function DurationHistograms({ report }: { report: EvalReport }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(200px,100%),1fr))] gap-6">
      {report.categories.map((category) => {
        const values = report.passedDurations[category.id] ?? [];
        return (
          <section className="flex min-w-0 flex-col gap-2" key={category.id}>
            <div className="flex flex-col gap-1">
              <h3 className="font-semibold">{category.label}</h3>
              <p className="text-muted-foreground text-sm tabular-nums">
                {values.length === 0
                  ? "No test passed"
                  : `${values.length} passed, ${formatTime(Math.min(...values))} to ${formatTime(Math.max(...values))}`}
              </p>
            </div>
            <Histogram values={values} />
          </section>
        );
      })}
    </div>
  );
}
