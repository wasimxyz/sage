import { TriangleAlertIcon } from "lucide-react";

import { InfoTip } from "@/components/info-tip";
import { Panel } from "@/components/panel";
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

function Card({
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
    <div className="bg-card min-w-0 rounded-xl border px-4 py-3.5">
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
    </div>
  );
}

/** Good examples, pairs, bad examples, and how much of it overlaps the eval set. */
export function StatCards({ counts }: { counts: MarkCounts }) {
  return (
    <section
      aria-label="Marks by type"
      className="grid grid-cols-[repeat(auto-fit,minmax(160px,1fr))] gap-3"
    >
      <Card
        label="Good examples"
        swatch="bg-series-3"
        tip={goodTip}
        tipLabel="About good examples"
      >
        {counts.good}
      </Card>
      <Card
        label="Pairs"
        swatch="bg-series-1"
        tip={pairTip}
        tipLabel="About pairs"
      >
        {counts.pair}
      </Card>
      <Card
        label="Bad examples"
        swatch="bg-series-2"
        tip={badTip}
        tipLabel="About bad examples"
      >
        {counts.bad}
      </Card>
      <div className="bg-warn-soft border-warn-line text-warn min-w-0 rounded-xl border px-4 py-3.5">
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
      </div>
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

function share(count: number, max: number): number {
  return max === 0 ? 0 : (count / max) * 100;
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
        <div>
          {rows.map((row) => (
            <div
              className="grid h-[30px] grid-cols-[96px_minmax(0,1fr)_32px] items-center gap-3 text-[13px] sm:grid-cols-[110px_minmax(0,1fr)_36px]"
              key={row.expect}
              title={`${expectLabel(row.expect)}: ${row.good} good, ${row.pair} pairs, ${row.bad} bad`}
            >
              <span className="truncate">{expectLabel(row.expect)}</span>
              <span aria-hidden="true" className="flex h-3.5 gap-0.5">
                <span
                  className="bg-series-3 rounded-l-[3px]"
                  style={{ width: `${share(row.good, max)}%` }}
                />
                <span
                  className="bg-series-1"
                  style={{ width: `${share(row.pair, max)}%` }}
                />
                <span
                  className="bg-series-2 rounded-r-[3px]"
                  style={{ width: `${share(row.bad, max)}%` }}
                />
              </span>
              <span className="text-right font-semibold tabular-nums">
                {row.total}
              </span>
            </div>
          ))}
        </div>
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
