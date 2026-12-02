import { TriangleAlertIcon } from "lucide-react";
import { RowChart } from "@/components/charts/row-chart";
import { InfoTip } from "@/components/info-tip";
import { Panel } from "@/components/panel";
import { Card } from "@/components/ui/card";
import { expectLabel } from "@/lib/reports/item-view.ts";
import {
  type CoverageRow,
  coverageWarnings,
  type MarkCounts,
} from "@/lib/reports/training.ts";

const goodTip =
  "Replies to copy. They become plain chat examples for supervised fine-tuning.";
const pairTip =
  "One reply to prefer and one to avoid, for the same message. They come from your rewrites and from items one setup fixed in compare. Used for preference training such as DPO.";
const badTip =
  "Replies to avoid. On their own they aren't exported. Write a better reply for one to turn it into a pair.";
const overlapTip =
  "Every marked reply comes from a made-up person in the eval set. A model trained on them and then graded on the same people looks better than it is. Hold some people out when you export, and grade the next sweep on only those people.";

function StatCard({
  children,
  label,
  swatch,
  tip,
  tipLabel,
}: {
  children: React.ReactNode;
  label: string;
  swatch: string;
  tip: string;
  tipLabel: string;
}) {
  return (
    <Card className="min-w-0 gap-0 px-4 py-3.5">
      <div className="text-muted-foreground flex items-center gap-2 text-xs">
        <span
          aria-hidden="true"
          className={`size-2.5 flex-none rounded-[3px] ${swatch}`}
        />
        {label}
        <InfoTip className="ml-0" label={tipLabel}>
          {tip}
        </InfoTip>
      </div>
      <div className="text-[28px] leading-tight font-medium tabular-nums">
        {children}
      </div>
    </Card>
  );
}

/** Good examples, pairs, bad examples, and how much of it overlaps the eval set. */
export function StatCards({ counts }: { counts: MarkCounts }) {
  return (
    <section
      aria-label="Marks by type"
      className="grid grid-cols-[repeat(auto-fit,minmax(160px,1fr))] gap-3"
    >
      <StatCard
        label="Good examples"
        swatch="bg-series-3"
        tip={goodTip}
        tipLabel="About good examples"
      >
        {counts.good}
      </StatCard>
      <StatCard
        label="Pairs"
        swatch="bg-series-1"
        tip={pairTip}
        tipLabel="About pairs"
      >
        {counts.pair}
      </StatCard>
      <StatCard
        label="Bad examples"
        swatch="bg-series-2"
        tip={badTip}
        tipLabel="About bad examples"
      >
        {counts.bad}
      </StatCard>
      <Card className="bg-warn-soft ring-warn-line text-warn min-w-0 gap-0 px-4 py-3.5">
        <div className="flex items-center gap-2 text-xs font-semibold">
          <TriangleAlertIcon aria-hidden="true" className="size-3.5" />
          Overlaps the eval set
          <InfoTip className="ml-0" label="About the eval set">
            {overlapTip}
          </InfoTip>
        </div>
        <div className="text-[28px] leading-tight font-medium tabular-nums">
          {counts.total}{" "}
          <span className="text-[13px] font-normal">of {counts.total}</span>
        </div>
        <div className="text-xs">Hold some people out below</div>
      </Card>
    </section>
  );
}

const coverageTip =
  "How many examples you have for each kind of message. A fine-tuned model copies what it sees, so a kind with few examples, like crisis, may get worse after training.";

function Legend() {
  const items = [
    { label: "Good", swatch: "bg-series-3" },
    { label: "Pairs", swatch: "bg-series-1" },
    { label: "Bad", swatch: "bg-series-2" },
  ];
  return (
    <div className="text-muted-foreground flex gap-3 text-xs">
      {items.map((item) => (
        <span className="inline-flex items-center gap-1.5" key={item.label}>
          <span
            aria-hidden="true"
            className={`size-2.5 rounded-[3px] ${item.swatch}`}
          />
          {item.label}
        </span>
      ))}
    </div>
  );
}

/** Examples for each kind of message, as stacked bars, and a warning for each kind with under three. */
export function CoveragePanel({ rows }: { rows: readonly CoverageRow[] }) {
  const max = Math.max(1, ...rows.map((row) => row.total));
  const warnings = coverageWarnings(rows);
  return (
    <Panel
      className="flex-[3_1_560px]"
      right={<Legend />}
      tip={{ content: coverageTip, label: "About coverage" }}
      title="Coverage by kind of message"
    >
      {rows.length === 0 ? (
        <p className="text-muted-foreground text-[13px]">
          Nothing is marked yet. Mark replies in the reader or in compare, and
          the kinds of message they answer show here.
        </p>
      ) : (
        <RowChart
          ariaLabel="How many good examples, pairs, and bad examples each kind of message has"
          domain={[0, Math.max(1, max)]}
          narrow={{ label: 96, right: 40, rightStrong: 36 }}
          rowHeight={30}
          rows={rows.map((row) => ({
            key: row.expect,
            label: expectLabel(row.expect),
            mark: {
              kind: "stack",
              parts: [
                { color: "var(--series-3)", key: "good", value: row.good },
                { color: "var(--series-1)", key: "pair", value: row.pair },
                { color: "var(--series-2)", key: "bad", value: row.bad },
              ],
            },
            right: String(row.total),
            tip: {
              lines: [
                `${row.good} good`,
                `${row.pair} ${row.pair === 1 ? "pair" : "pairs"}`,
                `${row.bad} bad`,
              ],
              title: expectLabel(row.expect),
            },
          }))}
          track="transparent"
          wide={{ label: 110, right: 40, rightStrong: 36 }}
        />
      )}
      {warnings.length === 0 ? null : (
        <ul className="text-warn mt-2 flex flex-col gap-1 text-xs">
          {warnings.map((line) => (
            <li className="flex items-center gap-1.5" key={line}>
              <TriangleAlertIcon
                aria-hidden="true"
                className="size-3.5 flex-none"
              />
              {line}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
