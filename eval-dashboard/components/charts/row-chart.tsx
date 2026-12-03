"use client";

import { useRouter } from "next/navigation";
import {
  type MouseEvent,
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
// what each row draws: a bar (with an optional tick), a bar from zero, a
// dumbbell, a strip of dots, a stacked bar, or a row of heat-map cells. Every
// row chart in the dashboard is this one, so they share their axes, sizes,
// links, and tooltip.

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

export interface HeatCell {
  fill: string;
  href?: string;
  title: string;
}

export type RowMark =
  | { color: string; kind: "bar"; tick?: number; value: number | null }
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
  | { kind: "dots"; mean: number | null; values: readonly number[] }
  | { kind: "stack"; parts: readonly StackPart[] }
  | { cells: readonly HeatCell[]; kind: "cells" };

export interface ChartRow {
  /** Where the label goes. */
  href?: string;
  key: string;
  label: string;
  /** A series colour for a dot before the label. */
  labelDot?: string;
  mark: RowMark;
  /** Bold text at the right end of the row. */
  right?: string;
  rightColor?: string;
  /** Faint text after `right`. */
  rightNote?: string;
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

/** Below this width the chart narrows its label and value columns. */
const compactWidth = 520;

interface Columns {
  label: number;
  right: number;
  rightStrong: number;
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
  const max = Math.max(4, Math.floor(width / 6.6));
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

/** A link inside the chart. It opens in the app, without a full page load. */
function SvgLink({
  children,
  go,
  href,
}: {
  children: ReactElement;
  go: (href: string) => void;
  href: string;
}) {
  const handleClick = useCallback(
    (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      go(href);
    },
    [go, href]
  );
  return (
    <a
      className="cursor-pointer hover:underline"
      href={href}
      onClick={handleClick}
    >
      {children}
    </a>
  );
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
          rx={3}
          width={end - box.x}
          x={box.x}
          y={box.y}
        />
      )}
      {mark.tick === undefined ? null : (
        <rect
          fill="var(--foreground)"
          height={box.height}
          rx={1}
          width={3}
          x={Math.min(
            box.x + box.width - 3,
            Math.max(box.x, at(mark.tick) - 1.5)
          )}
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
      rx={3}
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

function dotsMark(mark: Mark<"dots">, { at, box, mid }: Scale): ReactElement {
  return (
    <g>
      <line
        stroke="var(--line)"
        x1={box.x}
        x2={box.x + box.width}
        y1={mid}
        y2={mid}
      />
      {mark.values.map((value, index) => (
        <circle
          cx={at(value)}
          cy={mid}
          fill="var(--faint)"
          // biome-ignore lint/suspicious/noArrayIndexKey: dots have no id, and their order never changes
          key={index}
          r={4.5}
          stroke="var(--card)"
          strokeWidth={2}
        />
      ))}
      {mark.mean === null ? null : (
        <rect
          fill="var(--foreground)"
          height={box.height}
          rx={1.5}
          width={3}
          x={at(mark.mean) - 1.5}
          y={box.y}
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

function cellsMark(
  mark: Mark<"cells">,
  { box }: Scale,
  go: (href: string) => void
): ReactElement {
  const gap = 3;
  const count = mark.cells.length;
  const width = (box.width - gap * (count - 1)) / Math.max(1, count);
  return (
    <g>
      {mark.cells.map((cell, index) => {
        const x = box.x + index * (width + gap);
        // A cell is a link to the setup's failures of that check when it has any.
        return cell.href === undefined ? (
          <rect
            fill={cell.fill}
            height={box.height}
            // biome-ignore lint/suspicious/noArrayIndexKey: one cell for each column, in column order
            key={index}
            rx={3}
            width={width}
            x={x}
            y={box.y}
          >
            <title>{cell.title}</title>
          </rect>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: one cell for each column, in column order
          <SvgLink go={go} href={cell.href} key={index}>
            <rect
              fill={cell.fill}
              height={box.height}
              rx={3}
              width={width}
              x={x}
              y={box.y}
            >
              <title>{cell.title}</title>
            </rect>
          </SvgLink>
        );
      })}
    </g>
  );
}

function renderMark(
  row: ChartRow,
  box: Box,
  domain: readonly [number, number],
  go: (href: string) => void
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
    case "dots":
      return dotsMark(mark, scale);
    case "stack":
      return stackMark(mark, scale, max);
    case "cells":
      return cellsMark(mark, scale, go);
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
    <div className="border-border/50 bg-background grid max-w-72 min-w-32 gap-1 rounded-lg border px-2.5 py-1.5 text-xs shadow-xl">
      <div className="font-medium">{row.tip.title}</div>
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
  barSize = 14,
  className,
  domain,
  narrow = { label: 120, right: 96, rightStrong: 48 },
  rowHeight = 28,
  rows,
  ticks,
  track = "var(--muted)",
  wide = { label: 190, right: 128, rightStrong: 60 },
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
  const router = useRouter();
  const { box, columns } = useColumns(wide, narrow);
  const byKey = useMemo(
    () => new Map(rows.map((row) => [row.key, row])),
    [rows]
  );
  const go = useCallback((href: string) => router.push(href), [router]);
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
      return renderMark(payload, background, domain, go) ?? <g />;
    },
    [domain, go]
  );
  const leftTick = useCallback(
    (props: YAxisTickContentProps) => {
      const found = tickRow(props, byKey);
      if (found === undefined) {
        return <g />;
      }
      const { row, x, y } = found;
      const start = x + tickInset - columns.label + 2;
      const textStart = row.labelDot === undefined ? start : start + 14;
      const text = (
        <text
          dominantBaseline="central"
          fill="var(--foreground)"
          fontSize={13}
          x={textStart}
          y={y}
        >
          <title>{row.label}</title>
          {fitText(row.label, x - textStart - 8)}
        </text>
      );
      return (
        <g>
          {row.labelDot === undefined ? null : (
            <circle cx={start + 4} cy={y} fill={row.labelDot} r={4} />
          )}
          {row.href === undefined ? (
            text
          ) : (
            <SvgLink go={go} href={row.href}>
              {text}
            </SvgLink>
          )}
        </g>
      );
    },
    [byKey, columns.label, go]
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
              fontSize={13}
              fontWeight={600}
              textAnchor="end"
              x={x - tickInset + columns.rightStrong}
              y={y}
            >
              {row.right}
            </text>
          )}
          {row.rightNote === undefined ? null : (
            <text
              dominantBaseline="central"
              fill="var(--faint)"
              fontSize={12}
              textAnchor="end"
              x={x - tickInset + columns.right - 4}
              y={y}
            >
              {row.rightNote}
            </text>
          )}
        </g>
      );
    },
    [byKey, columns.right, columns.rightStrong]
  );
  const formatTick = useCallback(
    (value: number) =>
      ticks?.find((tick) => tick.value === value)?.label ?? String(value),
    [ticks]
  );
  const top = bands === undefined ? 0 : 18;
  const bottom = ticks === undefined ? 0 : 22;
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
                fill: "var(--faint)",
                fontSize: 11,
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
            hide={ticks === undefined}
            tick={{ fill: "var(--faint)", fontSize: 11 }}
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
            background={{ fill: track, radius: 3 }}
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
