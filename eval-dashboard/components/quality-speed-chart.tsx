"use client";

import { useRouter } from "next/navigation";
import {
  type MouseEvent,
  type SyntheticEvent,
  useCallback,
  useMemo,
  useState,
} from "react";
import {
  CartesianGrid,
  ReferenceArea,
  Scatter,
  ScatterChart,
  XAxis,
  YAxis,
} from "recharts";

import { Panel } from "@/components/panel";
import { type ChartConfig, ChartContainer } from "@/components/ui/chart";
import { formatPerItem, formatScore } from "@/lib/reports/format.ts";
import { mustPassVerdict } from "@/lib/reports/must-pass.ts";
import {
  type ScatterChart as ScatterData,
  type ScatterPoint,
  setupHref,
} from "@/lib/reports/sweep-view.ts";
import { cn } from "@/lib/utils";

// The "Quality and speed" chart: one numbered dot for each setup, the median
// wait for the first word across and the quality score up. A filled dot fails
// no must-pass check, and a red ring fails at least one. The shaded area is
// past the speed limit.

const chartConfig = {} satisfies ChartConfig;

const margin = { bottom: 0, left: 0, right: 16, top: 16 };
const axisTick = { fill: "var(--muted-foreground)", fontSize: 12 };

interface Datum extends ScatterPoint {
  x: number;
  y: number;
}

/** The dot under the pointer or the keyboard focus, and where its card goes. */
interface ActiveDot {
  above: boolean;
  height: number;
  point: Datum;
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

/** What recharts passes to a dot's shape. */
interface DotProps {
  cx?: number;
  cy?: number;
  payload?: Datum;
}

/** One setup as a 24px circle with its rank inside. It opens the setup's report. */
function Dot({
  cx,
  cy,
  href,
  onLeave,
  onShow,
  payload,
}: DotProps & {
  href: (setupId: string) => string;
  onLeave: () => void;
  onShow: (dot: ActiveDot) => void;
}) {
  const router = useRouter();
  const target = payload === undefined ? "" : href(payload.setupId);
  const handleClick = useCallback(
    (event: MouseEvent) => {
      event.preventDefault();
      router.push(target);
    },
    [router, target]
  );
  const handleShow = useCallback(
    (event: SyntheticEvent<Element>) => {
      if (cx === undefined || cy === undefined || payload === undefined) {
        return;
      }
      const height = event.currentTarget.closest("svg")?.clientHeight ?? 0;
      onShow({ above: cy > height / 2, height, point: payload, x: cx, y: cy });
    },
    [cx, cy, onShow, payload]
  );
  if (cx === undefined || cy === undefined || payload === undefined) {
    return null;
  }
  const passes = payload.hardFailed.length === 0;
  return (
    <a
      aria-label={`#${payload.rank} ${payload.title}: quality score ${formatScore(payload.rubricMean)}, wait ${payload.waitSeconds.toFixed(1)} s. ${mustPassVerdict(payload)}`}
      className="group/dot outline-none"
      href={target}
      onBlur={onLeave}
      onClick={handleClick}
      onFocus={handleShow}
      onMouseEnter={handleShow}
      onMouseLeave={onLeave}
    >
      <circle
        className="opacity-0 group-hover/dot:opacity-100 group-focus-visible/dot:opacity-100"
        cx={cx}
        cy={cy}
        fill="none"
        r={15}
        stroke="var(--ring)"
        strokeWidth={2}
      />
      {/* The ring of a setup that fails is drawn inside the 24px. */}
      <circle
        cx={cx}
        cy={cy}
        fill={passes ? "var(--foreground)" : "var(--card)"}
        r={passes ? 12 : 11}
        stroke={passes ? "none" : "var(--fail)"}
        strokeWidth={2}
      />
      <text
        dominantBaseline="central"
        fill={passes ? "var(--background)" : "var(--fail-strong)"}
        fontSize={12}
        fontWeight={600}
        textAnchor="middle"
        x={cx}
        y={cy}
      >
        {payload.rank}
      </text>
    </a>
  );
}

/** The card for the dot under the pointer or the focus. */
function PointCard({ dot }: { dot: ActiveDot }) {
  const { above, height, point, x, y } = dot;
  return (
    <div
      className="bg-foreground text-background pointer-events-none absolute z-10 flex w-56 flex-col gap-1 rounded-lg p-3 text-sm"
      style={{
        left: `clamp(0px, ${x - 112}px, calc(100% - 224px))`,
        ...(above ? { bottom: height - y + 20 } : { top: y + 20 }),
      }}
    >
      <p className="text-sm font-semibold">
        #{point.rank} {point.title}
      </p>
      <p className="tabular-nums">
        Quality score {formatScore(point.rubricMean)}
      </p>
      <p className="tabular-nums">
        Wait for first word {point.waitSeconds.toFixed(1)} s
      </p>
      <p className="tabular-nums">
        Failures per item {formatPerItem(point.countedRate)}
      </p>
      <p className="font-semibold">{mustPassVerdict(point)}</p>
    </div>
  );
}

function LegendDot({ className, label }: { className: string; label: string }) {
  return (
    <span className="flex items-center gap-1">
      <span
        aria-hidden="true"
        className={cn("size-3 flex-none rounded-full", className)}
      />
      {label}
    </span>
  );
}

/** The card with the chart. The plot grows to the height of the card beside it. */
export function QualitySpeedPanel({
  chart,
  sweepId,
}: {
  chart: ScatterData;
  sweepId: string;
}) {
  const { omitted, points, speedLimitSeconds, x, y } = chart;
  const [active, setActive] = useState<ActiveDot>();
  const hide = useCallback(() => setActive(undefined), []);
  const href = useCallback(
    (setupId: string) => setupHref(sweepId, setupId),
    [sweepId]
  );
  const whole = points.every((point) => point.unmeasured.length === 0);
  // The best setup is drawn last, so it sits on top.
  const data = useMemo<Datum[]>(
    () =>
      points
        .map((point) => ({
          ...point,
          x: point.waitSeconds,
          y: point.rubricMean,
        }))
        .sort((a, b) => b.rank - a.rank),
    [points]
  );
  const shape = useMemo(
    () => <Dot href={href} onLeave={hide} onShow={setActive} />,
    [hide, href]
  );
  return (
    <Panel
      contentClassName="flex-1"
      right={
        <div className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-sm">
          <LegendDot
            className="bg-foreground"
            label={whole ? "Passes" : "Passes the checks measured"}
          />
          <LegendDot
            className="border-fail border-2"
            label="Fails a must-pass check"
          />
        </div>
      }
      title="Quality and speed"
    >
      <div className="relative min-h-48 flex-1">
        <ChartContainer
          aria-label="Quality score against the wait for the first word, one dot for each setup"
          className="absolute inset-0 aspect-auto h-full w-full"
          config={chartConfig}
          role="group"
        >
          <ScatterChart accessibilityLayer={false} margin={margin}>
            <CartesianGrid stroke="var(--line)" vertical={false} />
            <ReferenceArea
              fill="var(--fail-soft)"
              fillOpacity={1}
              label={{
                fill: "var(--fail-strong)",
                fontSize: 12,
                position: "insideTopRight",
                value: `Too slow, over ${speedLimitSeconds} s`,
              }}
              x1={speedLimitSeconds}
              x2={x.max}
            />
            <XAxis
              axisLine={{ stroke: "var(--border)" }}
              dataKey="x"
              domain={[x.min, x.max]}
              height={24}
              tick={axisTick}
              tickFormatter={formatSecondsTick}
              tickLine={false}
              ticks={ticksOf(x.min, x.max, 10)}
              type="number"
            />
            <YAxis
              axisLine={false}
              dataKey="y"
              domain={[y.min, y.max]}
              tick={axisTick}
              tickFormatter={formatScoreTick}
              tickLine={false}
              ticks={ticksOf(y.min, y.max, 0.1)}
              type="number"
              width={40}
            />
            <Scatter data={data} isAnimationActive={false} shape={shape} />
          </ScatterChart>
        </ChartContainer>
        {active ? <PointCard dot={active} /> : null}
      </div>
      <p className="text-muted-foreground text-center text-sm">
        Up: quality score. Across: wait for first word.
        {omitted > 0
          ? ` ${omitted} ${omitted === 1 ? "setup is" : "setups are"} missing one of the two.`
          : ""}
      </p>
    </Panel>
  );
}
