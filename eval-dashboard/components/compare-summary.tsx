import {
  ArrowDownIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  MinusIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { RowChart } from "@/components/charts/row-chart";
import { InfoTip } from "@/components/info-tip";
import { Panel } from "@/components/panel";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import type {
  DeltaTile,
  ItemOutcome,
  OutcomeSegment,
} from "@/lib/reports/compare.ts";
import { cn } from "@/lib/utils";

/** What differs between A and B, as chips, and a tip on what they share. */
export function DifferenceRow({
  differences,
  shared,
}: {
  differences: readonly { a: string; b: string; key: string; label: string }[];
  shared: { label: string; text: string };
}) {
  return (
    <div className="flex flex-wrap items-center gap-2.5 text-[13px]">
      {differences.length === 0 ? null : (
        <span className="text-muted-foreground">What's different:</span>
      )}
      {differences.map((difference) => (
        <Badge
          className="bg-card h-auto gap-2 rounded-lg px-2.5 py-1 text-[13px] font-normal whitespace-normal"
          key={difference.key}
          variant="outline"
        >
          {difference.label}
          <b className="font-semibold">{difference.a}</b>
          <ArrowRightIcon aria-hidden="true" className="size-3.5" />
          <b className="font-semibold">{difference.b}</b>
        </Badge>
      ))}
      <span className="text-muted-foreground inline-flex items-center">
        {shared.label}
        {shared.text.length === 0 ? null : (
          <InfoTip label="Shared settings">{shared.text}</InfoTip>
        )}
      </span>
    </div>
  );
}

const toneClass = {
  better: "text-better-text",
  neutral: "text-muted-foreground",
  worse: "text-fail",
} as const;

function TileIcon({ tile }: { tile: DeltaTile }) {
  const className = "size-3";
  if (tile.id === "hard" && tile.b !== "0") {
    return <TriangleAlertIcon aria-hidden="true" className={className} />;
  }
  if (tile.direction === "up") {
    return <ArrowUpIcon aria-hidden="true" className={className} />;
  }
  if (tile.direction === "down") {
    return <ArrowDownIcon aria-hidden="true" className={className} />;
  }
  return <MinusIcon aria-hidden="true" className={className} />;
}

/** The five numbers that matter, A to B, each with how it changed. */
export function DeltaTiles({ tiles }: { tiles: readonly DeltaTile[] }) {
  return (
    <section
      aria-label="What changed"
      className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-3"
    >
      {tiles.map((tile) => {
        // A hard check that still fails is red, whether or not fewer fail than before.
        const tone = tile.id === "hard" && tile.b !== "0" ? "worse" : tile.tone;
        return (
          <Card className="gap-0 px-4 py-3.5" key={tile.id}>
            <div className="text-faint text-xs">{tile.label}</div>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-2 tabular-nums">
              <span className="text-faint text-[15px]">{tile.a}</span>
              <ArrowRightIcon
                aria-hidden="true"
                className="text-faint size-3 self-center"
              />
              <span className="text-2xl font-medium">{tile.b}</span>
            </div>
            <div
              className={cn(
                "mt-1 inline-flex items-center gap-1.5 text-xs font-semibold",
                toneClass[tone]
              )}
            >
              <TileIcon tile={tile} />
              {tile.delta}
            </div>
          </Card>
        );
      })}
    </section>
  );
}

const segmentColor: Record<ItemOutcome, { fill: string; text: string }> = {
  "both-fail": { fill: "var(--muted-foreground)", text: "var(--background)" },
  "both-pass": { fill: "var(--border)", text: "var(--subtle-foreground)" },
  broke: { fill: "var(--worse)", text: "white" },
  fixed: { fill: "var(--better)", text: "white" },
};

const noColumns = { label: 0, right: 0, rightStrong: 0 };

/** Every item both setups ran, as one bar: fixed, broke, both fail, both pass. */
export function OutcomePanel({
  compared,
  notes,
  segments,
  shortened,
}: {
  compared: number;
  /** Lines about items the bar leaves out. */
  notes: readonly string[];
  segments: readonly OutcomeSegment[];
  shortened: boolean;
}) {
  return (
    <Panel
      right={
        <span className="text-muted-foreground text-[13px] tabular-nums">
          {compared} {compared === 1 ? "item" : "items"}
        </span>
      }
      tip={{
        content: `Each of the ${compared} ${compared === 1 ? "item" : "items"} both setups ran, sorted by what happened to its hard and counted checks. Fixed: failed in A, passes in B. Broke: passed in A, fails in B. Read the broke ones first.`,
        label: "About item changes",
      }}
      title="Items, A to B"
    >
      {segments.length === 0 ? (
        <p className="text-muted-foreground text-[13px]">
          No item was run and graded by both setups.
        </p>
      ) : (
        <RowChart
          ariaLabel={segments
            .map((segment) => `${segment.label} ${segment.count}`)
            .join(", ")}
          barSize={36}
          domain={[
            0,
            segments.reduce((sum, segment) => sum + segment.weight, 0),
          ]}
          narrow={noColumns}
          rowHeight={40}
          rows={[
            {
              key: "items",
              label: "",
              mark: {
                kind: "stack",
                parts: segments.map((segment) => ({
                  color: segmentColor[segment.id].fill,
                  key: segment.id,
                  label: `${segment.label} ${segment.count}`,
                  textColor: segmentColor[segment.id].text,
                  value: segment.weight,
                })),
              },
              tip: {
                lines: segments.map(
                  (segment) => `${segment.label} ${segment.count}`
                ),
                title: "Items, A to B",
              },
            },
          ]}
          track="transparent"
          wide={noColumns}
        />
      )}
      {shortened ? (
        <p className="text-faint mt-1.5 text-xs">
          The both-pass bar is shortened so the small groups stay readable.
        </p>
      ) : null}
      {notes.map((note) => (
        <p className="text-faint mt-1.5 text-xs" key={note}>
          {note}
        </p>
      ))}
    </Panel>
  );
}
