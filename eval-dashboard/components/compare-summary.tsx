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
import { Card, CardContent } from "@/components/ui/card";
import type {
  DeltaTile,
  ItemOutcome,
  OutcomeSegment,
} from "@/lib/reports/compare.ts";
import { cn } from "@/lib/utils";

/** What differs between A and B, and a tip on what they share. */
export function DifferenceRow({
  differences,
  shared,
}: {
  differences: readonly { a: string; b: string; key: string; label: string }[];
  shared: { label: string; text: string };
}) {
  return (
    <p className="flex flex-wrap items-center gap-x-4 gap-y-2">
      {differences.length === 0 ? null : (
        <span className="text-muted-foreground">What's different:</span>
      )}
      {differences.map((difference) => (
        <span
          className="flex flex-wrap items-center gap-1"
          key={difference.key}
        >
          <span className="text-muted-foreground">{difference.label}</span>
          <b className="font-semibold">{difference.a}</b>
          <ArrowRightIcon aria-hidden="true" className="size-4" />
          <b className="font-semibold">{difference.b}</b>
        </span>
      ))}
      <span className="text-muted-foreground inline-flex items-center">
        {shared.label}
        {shared.text.length === 0 ? null : (
          <InfoTip label="Shared settings">{shared.text}</InfoTip>
        )}
      </span>
    </p>
  );
}

const toneClass = {
  better: "text-better-text",
  neutral: "text-muted-foreground",
  worse: "text-fail-strong",
} as const;

/** True for the must-pass tile when B fails a check. A dash means that none was measured. */
function stillFails(tile: DeltaTile): boolean {
  return tile.id === "hard" && Number(tile.b) > 0;
}

function TileIcon({ tile }: { tile: DeltaTile }) {
  const className = "size-4 flex-none";
  if (stillFails(tile)) {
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
    <Card aria-label="What changed" role="region">
      <CardContent>
        <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(176px,100%),1fr))] gap-4">
          {tiles.map((tile) => {
            // A must-pass check that still fails is red, whether or not fewer fail than before.
            const tone = stillFails(tile) ? "worse" : tile.tone;
            return (
              <div className="flex min-w-0 flex-col gap-1" key={tile.id}>
                <dt className="text-muted-foreground text-xs">{tile.label}</dt>
                <dd className="flex flex-wrap items-center gap-2 tabular-nums">
                  <span className="text-muted-foreground">{tile.a}</span>
                  <ArrowRightIcon
                    aria-hidden="true"
                    className="text-muted-foreground size-4"
                  />
                  <span className="text-2xl font-semibold">{tile.b}</span>
                </dd>
                <dd
                  className={cn(
                    "flex items-start gap-1 text-xs font-semibold",
                    toneClass[tone]
                  )}
                >
                  <TileIcon tile={tile} />
                  {tile.delta}
                </dd>
              </div>
            );
          })}
        </dl>
      </CardContent>
    </Card>
  );
}

const segmentColor: Record<ItemOutcome, { fill: string; text: string }> = {
  "both-fail": { fill: "var(--muted-foreground)", text: "var(--background)" },
  "both-pass": { fill: "var(--border)", text: "var(--subtle-foreground)" },
  broke: { fill: "var(--worse)", text: "var(--card)" },
  fixed: { fill: "var(--better)", text: "var(--card)" },
};

const noColumns = { label: 0, right: 0 };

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
  if (segments.length === 0) {
    return null;
  }
  return (
    <Panel
      note={`${compared} ${compared === 1 ? "item" : "items"}`}
      tip={{
        content: `Each of the ${compared} ${compared === 1 ? "item" : "items"} both setups ran, sorted by what happened to its must-pass and counted checks. Fixed: failed in A, passes in B. Broke: passed in A, fails in B. Read the broke ones first.`,
        label: "About item changes",
      }}
      title="Items, A to B"
    >
      <RowChart
        ariaLabel={segments
          .map((segment) => `${segment.label} ${segment.count}`)
          .join(", ")}
        barSize={32}
        domain={[0, segments.reduce((sum, segment) => sum + segment.weight, 0)]}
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
      {shortened ? (
        <p className="text-muted-foreground text-xs">
          The both-pass bar is shortened so the small groups stay readable.
        </p>
      ) : null}
      {notes.length === 0 ? null : (
        <p className="text-muted-foreground text-xs">{notes.join(" ")}</p>
      )}
    </Panel>
  );
}
