"use client";

import { useMemo } from "react";
import {
  CartesianGrid,
  ReferenceLine,
  Scatter,
  ScatterChart,
  XAxis,
  YAxis,
} from "recharts";

import { CrossIcon, TickIcon } from "@/components/hard-check-icons";
import {
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
} from "@/components/ui/chart";
import { formatRate, formatScore } from "@/lib/reports/format.ts";
import type { ScatterPoint } from "@/lib/reports/sweep-view.ts";
import { seriesColor } from "@/lib/series-color.ts";
import { cn } from "@/lib/utils";

// The "Quality and speed" chart: one dot for each setup, the median wait for
// the first word across and the rubric mean up. A filled dot passes every hard
// check, and a ring fails at least one. A line marks the speed limit.

const chartConfig = {
  rubricMean: { color: "var(--series-1)", label: "Rubric mean" },
} satisfies ChartConfig;

const margin = { bottom: 4, left: 0, right: 16, top: 14 };

interface Datum extends ScatterPoint {
  x: number;
  y: number;
}

function formatSecondsTick(value: number): string {
  return `${value} s`;
}

function formatScoreTick(value: number): string {
  return value.toFixed(2);
}

function ticksOf(min: number, max: number, step: number): number[] {
  const ticks: number[] = [];
  for (let value = min; value <= max + 1e-9; value += step) {
    ticks.push(Number(value.toFixed(2)));
  }
  return ticks;
}

interface DotProps {
  cx?: number;
  cy?: number;
  payload?: Datum;
}

/** One setup's dot: filled when it passes every hard check, a ring when it does not. */
function Dot({ cx, cy, payload }: DotProps) {
  if (cx === undefined || cy === undefined || payload === undefined) {
    return null;
  }
  const color = seriesColor(payload.colorIndex);
  return (
    <g>
      <circle
        cx={cx}
        cy={cy}
        fill={payload.passedHard ? color : "var(--card)"}
        r={6}
        stroke={color}
        strokeWidth={2}
      />
      {/* A larger target, so a dot is easy to hover. */}
      <circle cx={cx} cy={cy} fill="transparent" r={13} />
    </g>
  );
}

function ActiveDot(props: DotProps) {
  const { cx, cy } = props;
  if (cx === undefined || cy === undefined) {
    return null;
  }
  return (
    <g>
      <Dot {...props} />
      <circle
        cx={cx}
        cy={cy}
        fill="none"
        r={10}
        stroke="var(--foreground)"
        strokeWidth={1.5}
      />
    </g>
  );
}

interface CardProps {
  active?: boolean;
  payload?: readonly { payload?: Datum }[];
}

/** The card for the dot under the pointer. */
function PointCard({ active, payload }: CardProps) {
  const point = payload?.[0]?.payload;
  if (active !== true || point === undefined) {
    return null;
  }
  const failed = point.hardFailed.length;
  let hardText = "Passes every hard check";
  if (failed > 0) {
    hardText = `Fails ${failed} hard ${failed === 1 ? "check" : "checks"}`;
  }
  return (
    <div className="bg-foreground text-background w-[210px] rounded-lg px-3 py-2.5 text-xs leading-normal shadow-[0_8px_24px_rgba(24,32,27,0.2)]">
      <div className="text-[13px] font-semibold">
        #{point.rank} {point.model.length > 0 ? point.model : point.setupId}
      </div>
      {point.model.length > 0 ? (
        <div className="opacity-75">
          {point.prompt}, Thinking {point.thinking}
        </div>
      ) : null}
      <div className="mt-1.5 tabular-nums">
        Rubric mean {formatScore(point.rubricMean)}
      </div>
      <div className="tabular-nums">
        First word {point.waitSeconds.toFixed(1)} s
      </div>
      <div className="tabular-nums">
        Counted failures {formatRate(point.countedRate)}
      </div>
      <div
        className={cn(
          "mt-1 flex items-center gap-1 font-medium",
          failed === 0 ? "text-pass-soft" : "text-fail-soft"
        )}
      >
        {failed === 0 ? <TickIcon size={12} /> : <CrossIcon size={12} />}
        {hardText}
      </div>
    </div>
  );
}

export function QualitySpeedChart({
  label,
  points,
  speedLimitSeconds,
  x,
  y,
}: {
  label: string;
  points: ScatterPoint[];
  speedLimitSeconds: number;
  x: { max: number; min: number };
  y: { max: number; min: number };
}) {
  const data = useMemo<Datum[]>(
    () =>
      points.map((point) => ({
        ...point,
        x: point.waitSeconds,
        y: point.rubricMean,
      })),
    [points]
  );
  const xTicks = ticksOf(x.min, x.max, 10);
  const yTicks = ticksOf(y.min, y.max, 0.1);
  return (
    <div className="overflow-x-auto">
      <div className="min-w-[420px]">
        <p className="text-muted-foreground pl-11 text-[11px]">Rubric mean</p>
        <ChartContainer
          aria-label={label}
          className="aspect-auto h-[300px] w-full justify-start"
          config={chartConfig}
          role="img"
        >
          <ScatterChart margin={margin}>
            <CartesianGrid stroke="var(--line)" vertical={false} />
            <XAxis
              axisLine={{ stroke: "var(--border)" }}
              dataKey="x"
              domain={[x.min, x.max]}
              height={44}
              label={{
                fill: "var(--muted-foreground)",
                fontSize: 11,
                offset: 2,
                position: "insideBottom",
                value: "Median wait for the first word",
              }}
              tick={{ fill: "var(--faint)", fontSize: 11 }}
              tickFormatter={formatSecondsTick}
              tickLine={false}
              ticks={xTicks}
              type="number"
            />
            <YAxis
              axisLine={false}
              dataKey="y"
              domain={[y.min, y.max]}
              tick={{ fill: "var(--faint)", fontSize: 11 }}
              tickFormatter={formatScoreTick}
              tickLine={false}
              ticks={yTicks}
              type="number"
              width={44}
            />
            <ReferenceLine
              label={{
                fill: "var(--fail)",
                fontSize: 11,
                position: "insideBottomRight",
                value: `Fast enough limit, ${speedLimitSeconds} s`,
              }}
              stroke="var(--fail)"
              strokeWidth={1.5}
              x={speedLimitSeconds}
            />
            <ChartTooltip
              allowEscapeViewBox={{ x: false, y: false }}
              content={<PointCard />}
              cursor={false}
              defaultIndex={0}
              isAnimationActive={false}
            />
            <Scatter
              activeShape={<ActiveDot />}
              data={data}
              isAnimationActive={false}
              shape={<Dot />}
            />
          </ScatterChart>
        </ChartContainer>
      </div>
    </div>
  );
}
