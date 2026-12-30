"use client";

import {
  type ReactElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Bar,
  BarChart,
  ReferenceArea,
  ReferenceLine,
  XAxis,
  YAxis,
  type YAxisTickContentProps,
} from "recharts";

import {
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
} from "@/components/ui/chart";
import { cn } from "@/lib/utils";

// One recharts bar chart with a row for each label, and a custom shape for
// what each row draws: a bar, a bar from zero, a dumbbell, or a stacked bar. A
// bar looks like `RowBar`: an 8px track with 4px corners. Use `RowBar` for a
// plain number in each row, and this chart when the rows share an axis.

/** What the tooltip of a row says. */
export interface RowTip {
  lines: readonly string[];
  title: string;
}

export interface StackPart {
  color: string;
  key: string;
  /** Text drawn inside the segment when it is wide enough. */
  label?: string;
  textColor?: string;
  value: number;
}

export type RowMark =
  | { color: string; kind: "bar"; value: number | null }
  | { color: string; kind: "diverging"; value: number | null }
  | {
      /** The ring. */
      a: number | null;
      /** The dot. */
      b: number | null;
      dotColor: string;
      kind: "dumbbell";
      lineColor: string;
    }
  | { kind: "stack"; parts: readonly StackPart[] };

export interface ChartRow {
  key: string;
  label: string;
  mark: RowMark;
  /** Bold text at the right end of the row, right-aligned. */
  right?: string;
  rightColor?: string;
  tip?: RowTip;
}

export interface RowBand {
  fill: string;
  from: number;
  label: string;
  to: number;
}

const chartConfig = {} satisfies ChartConfig;

/** How far recharts puts a y-axis tick in from the axis edge: its tick size and margin. */
const tickInset = 8;

/** Below this width the chart narrows its label and value columns. Half a page is wider. */
const compactWidth = 420;

/** How high the axis under the rows is. */
const axisHeight = 24;

interface Columns {
  label: number;
  right: number;
}

function useColumns(wide: Columns, narrow: Columns) {
  const box = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const element = box.current;
    if (element === null) {
      return;
    }
    const observer = new ResizeObserver(([entry]) => {
      setCompact((entry?.contentRect.width ?? compactWidth) < compactWidth);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { box, columns: compact ? narrow : wide };
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** Cuts a label to about the width it has, so it never runs into the bars. */
function fitText(text: string, width: number): string {
  const max = Math.max(4, Math.floor(width / 6.9));
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

interface Box {
  height: number;
  width: number;
  x: number;
  y: number;
}

interface ShapeProps {
  background?: Box;
  payload?: ChartRow;
}

/** Where a value sits on the row, in pixels, and the row's middle. */
interface Scale {
  at: (value: number) => number;
  box: Box;
  mid: number;
  min: number;
}

type Mark<K extends RowMark["kind"]> = Extract<RowMark, { kind: K }>;

function barMark(mark: Mark<"bar">, { at, box }: Scale): ReactElement {
  const end = mark.value === null ? null : at(mark.value);
  return (
    <g>
      {end === null || end <= box.x ? null : (
        <rect
          fill={mark.color}
          height={box.height}
          rx={4}
          width={end - box.x}
          x={box.x}
          y={box.y}
        />
      )}
    </g>
  );
}

function divergingMark(
  mark: Mark<"diverging">,
  { at, box }: Scale
): ReactElement | null {
  if (mark.value === null) {
    return null;
  }
  const zero = at(0);
  const end = at(mark.value);
  return (
    <rect
      fill={mark.color}
      height={box.height}
      rx={4}
      width={Math.abs(end - zero)}
      x={Math.min(zero, end)}
      y={box.y}
    />
  );
}

function dumbbellMark(
  mark: Mark<"dumbbell">,
  { at, mid }: Scale
): ReactElement {
  const ring = mark.a === null ? null : at(mark.a);
  const dot = mark.b === null ? null : at(mark.b);
  return (
    <g>
      {ring === null || dot === null ? null : (
        <line
          stroke={mark.lineColor}
          strokeWidth={3}
          x1={ring}
          x2={dot}
          y1={mid}
          y2={mid}
        />
      )}
      {ring === null ? null : (
        <circle
          cx={ring}
          cy={mid}
          fill="var(--card)"
          r={5}
          stroke="var(--muted-foreground)"
          strokeWidth={2}
        />
      )}
      {dot === null ? null : (
        <circle
          cx={dot}
          cy={mid}
          fill={mark.dotColor}
          r={6}
          stroke="var(--card)"
          strokeWidth={2}
        />
      )}
    </g>
  );
}

function stackMark(
  mark: Mark<"stack">,
  { at, box, mid, min }: Scale,
  max: number
): ReactElement {
  let start = box.x;
  const total = mark.parts.reduce((sum, part) => sum + part.value, 0);
  const scale = total > 0 ? Math.min(1, (max - min) / total) : 0;
  return (
    <g>
      {mark.parts.map((part) => {
        const width = at(min + part.value * scale) - box.x;
        const x = start;
        start += width;
        if (width <= 0) {
          return null;
        }
        return (
          <g key={part.key}>
            <rect
              fill={part.color}
              height={box.height}
              stroke="var(--card)"
              strokeWidth={1}
              width={width}
              x={x}
              y={box.y}
            />
            {part.label === undefined || width < 56 ? null : (
              <text
                dominantBaseline="central"
                fill={part.textColor ?? "var(--background)"}
                fontSize={12}
                fontWeight={600}
                x={x + 10}
                y={mid}
              >
                {part.label}
              </text>
            )}
          </g>
        );
      })}
    </g>
  );
}

function renderMark(
  row: ChartRow,
  box: Box,
  domain: readonly [number, number]
): ReactElement | null {
  const [min, max] = domain;
  const scale: Scale = {
    at: (value: number) =>
      box.x + clamp01((value - min) / (max - min || 1)) * box.width,
    box,
    mid: box.y + box.height / 2,
    min,
  };
  const { mark } = row;
  switch (mark.kind) {
    case "bar":
      return barMark(mark, scale);
    case "diverging":
      return divergingMark(mark, scale);
    case "dumbbell":
      return dumbbellMark(mark, scale);
    case "stack":
      return stackMark(mark, scale, max);
    default:
      return null;
  }
}

/** The row and position of a tick, from what recharts passes. */
function tickRow(
  props: YAxisTickContentProps,
  byKey: ReadonlyMap<string, ChartRow>
): { row: ChartRow; x: number; y: number } | undefined {
  const row = byKey.get(String(props.payload.value));
  const x = Number(props.x);
  const y = Number(props.y);
  if (row === undefined || Number.isNaN(x) || Number.isNaN(y)) {
    return;
  }
  return { row, x, y };
}

/** The tooltip for the row under the pointer, in shadcn's tooltip look. */
function RowTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: readonly { payload?: ChartRow }[];
}) {
  const row = payload?.[0]?.payload;
  if (active !== true || row?.tip === undefined) {
    return null;
  }
  return (
    <div className="border-border/50 bg-background grid max-w-60 min-w-32 gap-1 rounded-lg border px-3 py-2 text-xs shadow-xl">
      <div className="font-semibold">{row.tip.title}</div>
      {row.tip.lines.map((line) => (
        <div className="text-muted-foreground tabular-nums" key={line}>
          {line}
        </div>
      ))}
    </div>
  );
}

/**
 * A recharts chart with one row for each label. `domain` is the scale of the
 * marks. `ticks` draws an axis under the rows. `zero` draws a line at 0.
 * `bands` shades parts of the scale, with a label above each.
 */
export function RowChart({
  ariaLabel,
  bands,
  barSize = 8,
  className,
  domain,
  narrow = { label: 120, right: 96 },
  rowHeight = 28,
  rows,
  ticks,
  track = "var(--muted)",
  wide = { label: 190, right: 128 },
  zero = false,
}: {
  ariaLabel: string;
  bands?: readonly RowBand[];
  barSize?: number;
  className?: string;
  domain: readonly [number, number];
  /** The label and value column widths on a narrow screen. */
  narrow?: Columns;
  rowHeight?: number;
  rows: readonly ChartRow[];
  /** The axis under the rows: each tick's value and its text. Plain data, so a server page can pass it. */
  ticks?: readonly { label: string; value: number }[];
  /** The colour of the track behind each row. */
  track?: string;
  /** The label and value column widths on a wide screen. */
  wide?: Columns;
  zero?: boolean;
}) {
  const { box, columns } = useColumns(wide, narrow);
  const byKey = useMemo(
    () => new Map(rows.map((row) => [row.key, row])),
    [rows]
  );
  const data = useMemo(
    () => rows.map((row) => ({ ...row, full: domain[1] })),
    [rows, domain]
  );
  const shape = useCallback(
    (props: unknown) => {
      const { background, payload } = props as ShapeProps;
      if (background === undefined || payload === undefined) {
        return <g />;
      }
      return renderMark(payload, background, domain) ?? <g />;
    },
    [domain]
  );
  const leftTick = useCallback(
    (props: YAxisTickContentProps) => {
      const found = tickRow(props, byKey);
      if (found === undefined) {
        return <g />;
      }
      const { row, x, y } = found;
      const start = x + tickInset - columns.label + 2;
      return (
        <text
          dominantBaseline="central"
          fill="var(--foreground)"
          fontSize={14}
          x={start}
          y={y}
        >
          <title>{row.label}</title>
          {fitText(row.label, x - start - 8)}
        </text>
      );
    },
    [byKey, columns.label]
  );
  const rightTick = useCallback(
    (props: YAxisTickContentProps) => {
      const found = tickRow(props, byKey);
      if (found === undefined) {
        return <g />;
      }
      const { row, x, y } = found;
      return (
        <g>
          {row.right === undefined ? null : (
            <text
              dominantBaseline="central"
              fill={row.rightColor ?? "var(--foreground)"}
              fontSize={14}
              fontWeight={600}
              textAnchor="end"
              x={x - tickInset + columns.right - 4}
              y={y}
            >
              {row.right}
            </text>
          )}
        </g>
      );
    },
    [byKey, columns.right]
  );
  const formatTick = useCallback(
    (value: number) =>
      ticks?.find((tick) => tick.value === value)?.label ?? String(value),
    [ticks]
  );
  const top = bands === undefined ? 0 : 18;
  const bottom = ticks === undefined ? 0 : axisHeight;
  const height = rows.length * rowHeight + top + bottom;
  return (
    <div className={cn("min-w-0", className)} ref={box}>
      <ChartContainer
        aria-label={ariaLabel}
        className="aspect-auto w-full"
        config={chartConfig}
        role="img"
        style={{ height }}
      >
        <BarChart
          barCategoryGap={0}
          data={data}
          layout="vertical"
          margin={{ bottom: 0, left: 0, right: 0, top }}
        >
          {bands?.map((band) => (
            <ReferenceArea
              fill={band.fill}
              fillOpacity={1}
              ifOverflow="visible"
              key={band.label}
              label={{
                fill: "var(--muted-foreground)",
                fontSize: 12,
                position: "top",
                value: band.label,
              }}
              x1={band.from}
              x2={band.to}
            />
          ))}
          <XAxis
            axisLine={false}
            domain={[domain[0], domain[1]]}
            height={axisHeight}
            hide={ticks === undefined}
            tick={{ fill: "var(--muted-foreground)", fontSize: 12 }}
            tickFormatter={formatTick}
            tickLine={false}
            ticks={ticks?.map((tick) => tick.value)}
            type="number"
          />
          <YAxis
            axisLine={false}
            dataKey="key"
            interval={0}
            tick={leftTick}
            tickLine={false}
            type="category"
            width={columns.label}
          />
          <YAxis
            axisLine={false}
            dataKey="key"
            interval={0}
            orientation="right"
            tick={rightTick}
            tickLine={false}
            type="category"
            width={columns.right}
            yAxisId="right"
          />
          {zero ? <ReferenceLine stroke="var(--input)" x={0} /> : null}
          <ChartTooltip
            content={<RowTooltip />}
            cursor={{ fill: "var(--row-hover)" }}
          />
          <Bar
            background={{ fill: track, radius: 4 }}
            barSize={barSize}
            dataKey="full"
            isAnimationActive={false}
            shape={shape}
          />
        </BarChart>
      </ChartContainer>
    </div>
  );
}
