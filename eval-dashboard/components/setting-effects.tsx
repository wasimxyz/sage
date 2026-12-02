import { SeriesDot } from "@/components/chip";
import { Panel } from "@/components/panel";
import { SegmentedLinks } from "@/components/segmented";
import {
  effectMetrics,
  effectValueText,
  type RankingSort,
  rankingSortHref,
  type SettingEffects,
} from "@/lib/reports/sweep-view.ts";

const tip =
  "Each row groups the setups that share one setting. Gray dots are single setups; the dark tick is their average. A big gap between rows means that setting matters a lot.";

/** Where a value sits on the strip, from 0 to 1. */
function place(value: number, min: number, max: number): number {
  if (max <= min) {
    return 0;
  }
  return Math.min(1, Math.max(0, (value - min) / (max - min)));
}

// The strip keeps 8px free at each end, as the design does, so a dot at either end is whole.
const at = (fraction: number) => `calc(8px + (100% - 16px) * ${fraction})`;

function Strip({
  dots,
  domain,
  mean,
}: {
  dots: { id: string; label: string; value: number }[];
  domain: { max: number; min: number };
  mean: number;
}) {
  return (
    <span aria-hidden="true" className="relative block h-6 min-w-0 flex-1">
      <span className="bg-line absolute inset-x-2 top-1/2 block h-px" />
      {dots.map((dot) => (
        <span
          className="bg-faint/70 ring-card absolute top-1/2 block size-[9px] -translate-x-1/2 -translate-y-1/2 rounded-full ring-2"
          key={dot.id}
          style={{ left: at(place(dot.value, domain.min, domain.max)) }}
          title={dot.label}
        />
      ))}
      <span
        className="bg-foreground absolute top-[3px] block h-[18px] w-[3px] -translate-x-1/2 rounded-[2px]"
        style={{ left: at(place(mean, domain.min, domain.max)) }}
      />
    </span>
  );
}

/**
 * What each setting that varies in the sweep does to one measure. The measure is
 * in the address, so a click on the toggle is a link and the page stays on the
 * server.
 */
export function SettingEffectsPanel({
  effects,
  labels,
  sort,
  sweepId,
}: {
  effects: SettingEffects;
  /** A name for each setup, for the hover text of its dot. */
  labels: ReadonlyMap<string, string>;
  sort: RankingSort;
  sweepId: string;
}) {
  return (
    <Panel
      className="flex-[3_1_560px]"
      right={
        <SegmentedLinks
          active={effects.metric}
          items={effectMetrics.map((metric) => ({
            href: rankingSortHref(sweepId, sort, metric.id),
            key: metric.id,
            label: metric.label,
          }))}
          label="Measure"
        />
      }
      tip={{ content: tip, label: "How to read setting effects" }}
      title="What each setting changes"
    >
      {effects.groups.length === 0 ? (
        <p className="text-muted-foreground text-[13px]">
          No setting differs between the setups with a report, so there is
          nothing to compare.
        </p>
      ) : (
        <>
          <p className="text-faint mb-1.5 text-xs">{effects.note}</p>
          {effects.groups.map((group) => (
            <div className="border-line border-t pt-2 pb-1" key={group.axis}>
              <h3 className="text-muted-foreground mb-0.5 text-xs font-semibold">
                {group.name}
              </h3>
              {group.rows.map((row) => (
                <div
                  className="flex h-7 items-center gap-3"
                  key={String(row.value)}
                >
                  <div className="flex w-[120px] flex-none items-center gap-1.5 text-[13px] max-sm:w-[96px]">
                    {row.colorIndex === undefined ? (
                      <span className="size-2 flex-none" />
                    ) : (
                      <SeriesDot colorIndex={row.colorIndex} />
                    )}
                    <span className="truncate">{row.label}</span>
                  </div>
                  <Strip
                    domain={effects.domain}
                    dots={row.dots.map((dot) => ({
                      id: dot.setupId,
                      label: `${labels.get(dot.setupId) ?? dot.setupId}: ${effectValueText(effects.metric, dot.value)}`,
                      value: dot.value,
                    }))}
                    mean={row.mean}
                  />
                  <div className="w-16 text-right font-semibold tabular-nums">
                    {effectValueText(effects.metric, row.mean)}
                  </div>
                </div>
              ))}
            </div>
          ))}
        </>
      )}
    </Panel>
  );
}
