import {
  ArrowDownIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  MinusIcon,
  TriangleAlertIcon,
} from "lucide-react";

import { InfoTip } from "@/components/info-tip";
import { Panel } from "@/components/panel";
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
        <span
          className="bg-card inline-flex flex-wrap items-center gap-2 rounded-lg border px-2.5 py-1"
          key={difference.key}
        >
          {difference.label}
          <b className="font-semibold">{difference.a}</b>
          <ArrowRightIcon aria-hidden="true" className="size-3.5" />
          <b className="font-semibold">{difference.b}</b>
        </span>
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
          <div className="bg-card rounded-xl border px-4 py-3.5" key={tile.id}>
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
          </div>
        );
      })}
    </section>
  );
}

const segmentClass: Record<ItemOutcome, string> = {
  "both-fail": "bg-muted-foreground text-primary-foreground",
  "both-pass": "bg-border text-subtle-foreground",
  broke: "bg-worse text-primary-foreground",
  fixed: "bg-better text-primary-foreground",
};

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
        <div
          aria-label={segments
            .map((segment) => `${segment.label} ${segment.count}`)
            .join(", ")}
          className="flex h-9 gap-0.5 overflow-hidden rounded-lg"
          role="img"
        >
          {segments.map((segment) => (
            <span
              className={cn(
                "flex min-w-0 items-center truncate px-2.5 text-xs font-semibold whitespace-nowrap",
                segmentClass[segment.id]
              )}
              key={segment.id}
              style={{ flex: `${segment.weight} 1 0` }}
              title={`${segment.label} ${segment.count}`}
            >
              {segment.label} {segment.count}
            </span>
          ))}
        </div>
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
