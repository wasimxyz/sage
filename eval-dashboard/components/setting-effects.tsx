import { RowChart } from "@/components/charts/row-chart";
import { Panel } from "@/components/panel";
import { SegmentedLinks } from "@/components/segmented";
import {
  effectMetrics,
  effectValueText,
  type RankingSort,
  rankingSortHref,
  type SettingEffects,
} from "@/lib/reports/sweep-view.ts";
import { seriesColor } from "@/lib/series-color.ts";

const tip =
  "Each row groups the setups that share one setting. Gray dots are single setups; the dark tick is their average. A big gap between rows means that setting matters a lot.";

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
              <RowChart
                ariaLabel={`${group.name}: ${effects.note}`}
                barSize={18}
                domain={[effects.domain.min, effects.domain.max]}
                narrow={{ label: 104, right: 60, rightStrong: 56 }}
                rows={group.rows.map((row) => ({
                  key: String(row.value),
                  label: row.label,
                  labelDot:
                    row.colorIndex === undefined
                      ? undefined
                      : seriesColor(row.colorIndex),
                  mark: {
                    kind: "dots",
                    mean: row.mean,
                    values: row.dots.map((dot) => dot.value),
                  },
                  right: effectValueText(effects.metric, row.mean),
                  tip: {
                    lines: [
                      `Average ${effectValueText(effects.metric, row.mean)}`,
                      ...row.dots.map(
                        (dot) =>
                          `${labels.get(dot.setupId) ?? dot.setupId}: ${effectValueText(effects.metric, dot.value)}`
                      ),
                    ],
                    title: row.label,
                  },
                }))}
                track="transparent"
                wide={{ label: 132, right: 68, rightStrong: 64 }}
              />
            </div>
          ))}
        </>
      )}
    </Panel>
  );
}
