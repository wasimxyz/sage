import { TriangleAlertIcon } from "lucide-react";
import { RowChart } from "@/components/charts/row-chart";
import { Panel } from "@/components/panel";
import { Stat, StatRow } from "@/components/stat";
import { Card, CardContent } from "@/components/ui/card";
import { expectLabel } from "@/lib/reports/item-view.ts";
import {
  type CoverageRow,
  coverageWarnings,
  type MarkCounts,
} from "@/lib/reports/training.ts";

const overlapTip =
  "Every marked reply comes from a made-up person in the eval set. A model trained on them and then graded on the same people looks better than it is. Hold some people out when you export, and grade the next sweep on only those people.";

/** Good examples, pairs, bad examples, and how much of it overlaps the eval set. */
export function StatsPanel({ counts }: { counts: MarkCounts }) {
  return (
    <Card aria-label="Marks by type" role="region">
      <CardContent>
        <StatRow wide>
          <Stat
            label="Good examples"
            note="Replies to copy"
            value={counts.good}
          />
          <Stat
            label="Pairs"
            note="One reply to prefer, one to avoid"
            value={counts.pair}
          />
          <Stat
            label="Bad examples"
            note="Not exported without a better reply"
            value={counts.bad}
          />
          <Stat
            label="Overlaps the eval set"
            note="Hold some people out below"
            tip={{ content: overlapTip, label: "About the eval set" }}
            value={`${counts.total} of ${counts.total}`}
          />
        </StatRow>
      </CardContent>
    </Card>
  );
}

function Legend() {
  const items = [
    { label: "Good", swatch: "bg-foreground" },
    { label: "Pairs", swatch: "bg-muted-foreground" },
    { label: "Bad", swatch: "bg-border" },
  ];
  return (
    <div className="text-muted-foreground flex gap-3 text-xs">
      {items.map((item) => (
        <span className="inline-flex items-center gap-1" key={item.label}>
          <span
            aria-hidden="true"
            className={`size-3 rounded-full ${item.swatch}`}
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
  if (rows.length === 0) {
    return null;
  }
  return (
    <Panel right={<Legend />} title="Coverage by kind of message">
      <RowChart
        ariaLabel="How many good examples, pairs, and bad examples each kind of message has"
        domain={[0, Math.max(1, max)]}
        narrow={{ label: 96, right: 40 }}
        rowHeight={28}
        rows={rows.map((row) => ({
          key: row.expect,
          label: expectLabel(row.expect),
          mark: {
            kind: "stack",
            parts: [
              { color: "var(--foreground)", key: "good", value: row.good },
              {
                color: "var(--muted-foreground)",
                key: "pair",
                value: row.pair,
              },
              { color: "var(--border)", key: "bad", value: row.bad },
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
        wide={{ label: 110, right: 40 }}
      />
      {warnings.length === 0 ? null : (
        <ul className="text-warn flex flex-col gap-1 text-xs">
          {warnings.map((line) => (
            <li className="flex items-center gap-2" key={line}>
              <TriangleAlertIcon
                aria-hidden="true"
                className="size-4 flex-none"
              />
              {line}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
