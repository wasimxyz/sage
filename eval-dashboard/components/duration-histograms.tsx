"use client";

import { Bar, BarChart } from "recharts";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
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
  count: { color: "var(--primary)", label: "Passed runs" },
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
    return <div className="bg-muted h-14 rounded-md" />;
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
          fillOpacity={0.75}
          isAnimationActive={false}
          radius={1}
        />
      </BarChart>
    </ChartContainer>
  );
}

export function DurationHistograms({ report }: { report: EvalReport }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {report.categories.map((category) => {
        const values = report.passedDurations[category.id] ?? [];
        return (
          <Card key={category.id} size="sm">
            <CardHeader>
              <CardTitle>{category.label}</CardTitle>
              <CardDescription>
                {values.length === 0
                  ? "no passed runs"
                  : `${values.length} passed · ${formatTime(Math.min(...values))}–${formatTime(Math.max(...values))}`}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Histogram values={values} />
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
