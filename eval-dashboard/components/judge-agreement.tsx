import Link from "next/link";
import { type ChartRow, RowChart } from "@/components/charts/row-chart";
import {
  DataTable,
  numberCell,
  TBody,
  Td,
  THead,
  Th,
  Tr,
} from "@/components/data-table";
import { TrustWarning } from "@/components/judge-panels";
import { Panel } from "@/components/panel";
import {
  type CalibrationReport,
  checkAgreementViews,
  repliesToGrade,
} from "@/lib/reports/calibration-report.ts";
import {
  agreeText,
  bandLabel,
  type DisagreementRow,
  type KappaRow,
  kappaRows,
  trustWarning,
} from "@/lib/reports/judge-view.ts";
import { cn } from "@/lib/utils";

const kappaTip =
  "How closely the judge's 1 to 5 scores match yours, where 1 means they always match and 0 means no better than chance. A one-point miss costs little. Below 0.4, don't use that score to pick a setup.";
const checksTip =
  "For each check, how often the judge's pass or fail matched yours. Missed means you failed a reply the judge passed. A false alarm means the judge failed a reply you passed. Misses matter most.";

/** The bands behind the bars: Poor below 0.4, Fair to 0.6, Good above. */
const bands = [
  { fill: "var(--border)", from: 0, label: bandLabel.poor, to: 0.4 },
  { fill: "var(--muted)", from: 0.4, label: bandLabel.fair, to: 0.6 },
  { fill: "var(--row-hover)", from: 0.6, label: bandLabel.good, to: 1 },
];

function chartRow(row: KappaRow): ChartRow {
  return {
    key: row.id,
    label: row.label,
    mark: {
      color: "var(--muted-foreground)",
      kind: "bar",
      value: row.kappa === null ? null : row.width / 100,
    },
    right: row.text,
    tip: { lines: [row.title], title: row.label },
  };
}

/** How closely the judge's 1 to 5 scores follow yours, one bar for each rubric item, over bands for Poor, Fair, and Good. */
export function KappaPanel({
  report,
}: {
  report: Pick<CalibrationReport, "items" | "rubricAgreement">;
}) {
  const rows = kappaRows(report);
  const warning = trustWarning(
    report.items.compared,
    repliesToGrade(report.items.compared)
  );
  if (rows.length === 0) {
    return null;
  }
  return (
    <Panel
      right={
        warning === undefined ? undefined : (
          <TrustWarning>{warning}</TrustWarning>
        )
      }
      tip={{ content: kappaTip, label: "How to read agreement" }}
      title="Agreement with your rubric scores"
    >
      <RowChart
        ariaLabel="How closely the judge's scores match yours, for each rubric item"
        bands={bands}
        domain={[0, 1]}
        narrow={{ label: 136, right: 40 }}
        rows={rows.map(chartRow)}
        track="transparent"
        wide={{ label: 200, right: 48 }}
      />
    </Panel>
  );
}

/** For each check, how often the judge and you said the same, and the ones it missed or flagged by mistake. */
export function CheckAgreementPanel({
  report,
}: {
  report: Pick<CalibrationReport, "checks">;
}) {
  const rows = checkAgreementViews(report);
  if (rows.length === 0) {
    return null;
  }
  return (
    <Panel
      tip={{ content: checksTip, label: "About check agreement" }}
      title="Agreement on checks"
    >
      <DataTable minWidth={380}>
        <THead>
          <Tr className="hover:bg-transparent">
            <Th>Check</Th>
            <Th className="text-right">Agree</Th>
            <Th className="text-right">Missed</Th>
            <Th className="text-right">False alarm</Th>
          </Tr>
        </THead>
        <TBody>
          {rows.map((row) => (
            <Tr key={row.id}>
              <Td>{row.label}</Td>
              <Td className={numberCell}>{agreeText(row.agreed, row.n)}</Td>
              <Td className={cn(numberCell, row.misses > 0 && "font-semibold")}>
                {row.misses}
              </Td>
              <Td className={numberCell}>{row.falseAlarms}</Td>
            </Tr>
          ))}
        </TBody>
      </DataTable>
    </Panel>
  );
}

/** Each check that went the other way, and each score two or more points apart, with a link to read the reply. */
export function DisagreementPanel({
  rows,
}: {
  rows: readonly DisagreementRow[];
}) {
  if (rows.length === 0) {
    return null;
  }
  return (
    <Panel
      note="Opposite checks, and scores 2 or more points apart"
      title="Where you disagree"
    >
      <DataTable minWidth={420}>
        <THead>
          <Tr className="hover:bg-transparent">
            <Th>Reply</Th>
            <Th>On</Th>
            <Th>You</Th>
            <Th>Judge</Th>
          </Tr>
        </THead>
        <TBody>
          {rows.map((row) => (
            <Tr key={`${row.id}-${row.reply}-${row.you}-${row.judge}`}>
              <Td>
                {row.href === undefined ? (
                  <span className="font-semibold">{row.reply}</span>
                ) : (
                  <Link
                    className="font-semibold underline-offset-4 hover:underline"
                    href={row.href}
                  >
                    {row.reply}
                  </Link>
                )}
              </Td>
              <Td>{row.on}</Td>
              <Td>{row.you}</Td>
              <Td>{row.judge}</Td>
            </Tr>
          ))}
        </TBody>
      </DataTable>
    </Panel>
  );
}

/** How to make the first calibration report. The page draws it only where grading saves. */
export function NoCalibration() {
  return (
    <Panel
      tip={{ content: kappaTip, label: "How to read agreement" }}
      title="Agreement with your rubric scores"
    >
      <p>
        A calibration report shows how far the judge agrees with your own
        grades. To make the first one:
      </p>
      <ol className="text-muted-foreground flex list-inside list-decimal flex-col gap-2">
        <li>
          Make a sample from a finished sweep with{" "}
          <code className="font-mono text-sm">
            npm --prefix agent run calibration-sample -- &lt;sweep id&gt;
          </code>
          .
        </li>
        <li>Grade it below.</li>
        <li>
          Run{" "}
          <code className="font-mono text-sm">make eval SWEEP=calibration</code>
          . The judge grades the same replies, and the report shows where it
          agrees with you.
        </li>
      </ol>
    </Panel>
  );
}
