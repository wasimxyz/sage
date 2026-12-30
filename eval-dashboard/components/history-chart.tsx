"use client";

import { useCallback } from "react";
import {
  CartesianGrid,
  LabelList,
  Line,
  LineChart,
  XAxis,
  YAxis,
} from "recharts";

import {
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
} from "@/components/ui/chart";
import { formatScore } from "@/lib/reports/format.ts";
import type { HistoryChart } from "@/lib/reports/overview-view.ts";

// One line of the "One setup across sweeps" panel: a value for each sweep, the
// oldest on the left. Hover a point for its date and value.

const chartConfig = {
  value: { color: "var(--foreground)", label: "Value" },
} satisfies ChartConfig;

interface CardProps {
  active?: boolean;
  payload?: readonly { payload?: { title: string } }[];
}

function PointCard({ active, payload }: CardProps) {
  const title = payload?.[0]?.payload?.title;
  if (active !== true || title === undefined) {
    return null;
  }
  return (
    <div className="bg-foreground text-background rounded-lg p-3 text-xs">
      {title}
    </div>
  );
}

function formatPercentTick(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function formatScoreTick(value: number): string {
  return formatScore(value);
}

interface LabelProps {
  index?: number;
  x?: number | string;
  y?: number | string;
}

export function SweepLineChart({
  chart,
  label,
}: {
  chart: HistoryChart;
  label: string;
}) {
  const last = chart.points.length - 1;
  const { latestText } = chart;
  const renderLatest = useCallback(
    ({ index, x, y }: LabelProps) => {
      if (index !== last || latestText === undefined) {
        return null;
      }
      return (
        <text
          fill="var(--foreground)"
          fontSize={12}
          fontWeight={600}
          textAnchor="end"
          x={Number(x) + 8}
          y={Number(y) - 12}
        >
          Latest {latestText}
        </text>
      );
    },
    [last, latestText]
  );
  return (
    <ChartContainer
      aria-label={label}
      className="aspect-auto h-[200px] w-full"
      config={chartConfig}
      role="img"
    >
      <LineChart
        data={chart.points}
        margin={{ bottom: 4, left: 0, right: 12, top: 26 }}
      >
        <CartesianGrid stroke="var(--line)" vertical={false} />
        <XAxis
          axisLine={{ stroke: "var(--border)" }}
          dataKey="axisLabel"
          interval="preserveStartEnd"
          minTickGap={8}
          padding={{ left: 32, right: 32 }}
          tick={{ fill: "var(--muted-foreground)", fontSize: 12 }}
          tickLine={false}
        />
        <YAxis
          axisLine={false}
          domain={chart.domain}
          tick={{ fill: "var(--muted-foreground)", fontSize: 12 }}
          tickFormatter={
            chart.id === "counted" ? formatPercentTick : formatScoreTick
          }
          tickLine={false}
          ticks={chart.ticks}
          width={44}
        />
        <ChartTooltip
          content={<PointCard />}
          cursor={{ stroke: "var(--border)" }}
          isAnimationActive={false}
        />
        <Line
          activeDot={{
            fill: "var(--foreground)",
            r: 6,
            stroke: "var(--card)",
            strokeWidth: 2,
          }}
          dataKey="value"
          dot={{
            fill: "var(--foreground)",
            r: 5,
            stroke: "var(--card)",
            strokeWidth: 2,
          }}
          isAnimationActive={false}
          stroke="var(--foreground)"
          strokeLinejoin="round"
          strokeWidth={2}
          type="linear"
        >
          <LabelList content={renderLatest} />
        </Line>
      </LineChart>
    </ChartContainer>
  );
}
