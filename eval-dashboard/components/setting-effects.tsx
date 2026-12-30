import { DataTable, TBody, Td, THead, Th, Tr } from "@/components/data-table";
import { Panel } from "@/components/panel";
import { RowBar } from "@/components/row-bar";
import { SegmentedLinks } from "@/components/segmented";
import {
  type EffectMetric,
  type EffectOption,
  type EffectRow,
  effectGapLabel,
  effectGapText,
  effectMetrics,
  effectValueText,
  type RankingSort,
  rankingSortHref,
} from "@/lib/reports/sweep-view.ts";

const tip =
  "Each number is the average of the setups that share an option. A large gap means that the setting matters a lot. The best option is the fewest failures per item, the highest quality score, or the shortest wait.";

function Option({
  metric,
  option,
}: {
  metric: EffectMetric;
  option: EffectOption;
}) {
  return (
    <>
      {option.label}
      <span className="text-muted-foreground tabular-nums">
        {" "}
        · {effectValueText(metric, option.mean)}
      </span>
    </>
  );
}

/**
 * What each setting that differs in the sweep does to one measure, the largest
 * gap first. The measure is in the address, so a click on the switch is a link
 * and the page stays on the server.
 */
export function SettingEffectsPanel({
  metric,
  rows,
  setups,
  sort,
  sweepId,
}: {
  metric: EffectMetric;
  rows: readonly EffectRow[];
  /** How many setups the sweep ranks. */
  setups: number;
  sort: RankingSort;
  sweepId: string;
}) {
  if (rows.length === 0) {
    return null;
  }
  const largest = Math.max(...rows.map((row) => row.gap));
  return (
    <Panel
      right={
        <SegmentedLinks
          active={metric}
          items={effectMetrics.map((item) => ({
            href: rankingSortHref(sweepId, sort, item.id, setups),
            key: item.id,
            label: item.label,
          }))}
          label="Measure"
        />
      }
      tip={{ content: tip, label: "How to read this table" }}
      title="What each setting changes"
    >
      <DataTable className="table-fixed" minWidth={640}>
        <THead>
          <Tr className="hover:bg-transparent">
            <Th className="w-[16%]" scope="col">
              Setting
            </Th>
            <Th className="w-[27%]" scope="col">
              Best option
            </Th>
            <Th className="w-[27%]" scope="col">
              Worst option
            </Th>
            <Th className="w-[30%]" scope="col">
              {effectGapLabel(metric)}
            </Th>
          </Tr>
        </THead>
        <TBody>
          {rows.map((row) => (
            <Tr key={row.axis}>
              <Th className="text-foreground text-sm font-semibold" scope="row">
                {row.name}
              </Th>
              <Td className="break-words">
                <Option metric={metric} option={row.best} />
              </Td>
              <Td className="break-words">
                <Option metric={metric} option={row.worst} />
              </Td>
              <Td>
                <div className="flex items-center gap-2">
                  <span className="w-20 flex-none whitespace-nowrap tabular-nums">
                    {effectGapText(metric, row)}
                  </span>
                  <RowBar className="max-w-40" max={largest} value={row.gap} />
                </div>
              </Td>
            </Tr>
          ))}
        </TBody>
      </DataTable>
    </Panel>
  );
}
