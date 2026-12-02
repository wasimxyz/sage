import Link from "next/link";
import { type ChartRow, RowChart } from "@/components/charts/row-chart";
import {
  DataTable,
  firstCell,
  lastCell,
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
const disagreeTip =
  "Each check that went the other way, and each score 2 or more points apart. Open one to read the reply, then fix your grade or the rubric.";

const fillColor = {
  fair: "var(--series-5)",
  good: "var(--pass)",
  none: "var(--muted)",
  poor: "var(--worse)",
} as const;

/** The bands behind the bars: Poor below 0.4, Fair to 0.6, Good above. */
const bands = [
  { fill: "var(--fail-soft)", from: 0, label: bandLabel.poor, to: 0.4 },
  { fill: "var(--warn-soft)", from: 0.4, label: bandLabel.fair, to: 0.6 },
  { fill: "var(--pass-soft)", from: 0.6, label: bandLabel.good, to: 1 },
];

function chartRow(row: KappaRow): ChartRow {
  return {
    key: row.id,
    label: row.label,
    mark: {
      color: fillColor[row.band],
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
  return (
    <Panel
      className="flex-[2_1_560px]"
      right={
        warning === undefined ? undefined : (
          <TrustWarning>{warning}</TrustWarning>
        )
      }
      tip={{ content: kappaTip, label: "How to read agreement" }}
      title="Agreement with your rubric scores"
    >
      {rows.length === 0 ? (
        <p className="text-muted-foreground text-[13px]">
          The report has no rubric scores to compare.
        </p>
      ) : (
        <RowChart
          ariaLabel="How closely the judge's scores match yours, for each rubric item"
          bands={bands}
          barSize={10}
          className="mt-3"
          domain={[0, 1]}
          narrow={{ label: 104, right: 44, rightStrong: 40 }}
          rows={rows.map(chartRow)}
          track="transparent"
          wide={{ label: 150, right: 48, rightStrong: 44 }}
        />
      )}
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
  return (
    <Panel
      className="flex-[1_1_460px]"
      flush
      tip={{ content: checksTip, label: "About check agreement" }}
      title="Agreement on checks"
    >
      {rows.length === 0 ? (
        <p className="text-muted-foreground px-[22px] pb-3 text-[13px]">
          No check was graded by both you and the judge.
        </p>
      ) : (
        <DataTable minWidth={380}>
          <THead>
            <Tr className="hover:bg-transparent">
              <Th className={firstCell}>Check</Th>
              <Th className="text-right">Agree</Th>
              <Th className="text-right">Missed</Th>
              <Th className={cn("text-right", lastCell)}>False alarm</Th>
            </Tr>
          </THead>
          <TBody>
            {rows.map((row) => (
              <Tr key={row.id}>
                <Td className={firstCell}>{row.label}</Td>
                <Td className="text-right tabular-nums">
                  {agreeText(row.agreed, row.n)}
                </Td>
                <Td
                  className={cn(
                    "text-right tabular-nums",
                    row.misses > 0 && "text-fail font-bold"
                  )}
                >
                  {row.misses}
                </Td>
                <Td
                  className={cn(
                    "text-muted-foreground text-right tabular-nums",
                    lastCell
                  )}
                >
                  {row.falseAlarms}
                </Td>
              </Tr>
            ))}
          </TBody>
        </DataTable>
      )}
    </Panel>
  );
}

/** Each check that went the other way, and each score two or more points apart, with a link to read the reply. */
export function DisagreementPanel({
  rows,
}: {
  rows: readonly DisagreementRow[];
}) {
  return (
    <Panel
      className="flex-[1_1_460px]"
      flush
      tip={{ content: disagreeTip, label: "About disagreements" }}
      title="Where you disagree"
    >
      {rows.length === 0 ? (
        <p className="text-muted-foreground px-[22px] pb-3 text-[13px]">
          You and the judge went the same way on every reply.
        </p>
      ) : (
        <DataTable minWidth={420}>
          <THead>
            <Tr className="hover:bg-transparent">
              <Th className={firstCell}>Reply</Th>
              <Th>On</Th>
              <Th>You</Th>
              <Th className={lastCell}>Judge</Th>
            </Tr>
          </THead>
          <TBody>
            {rows.map((row) => (
              <Tr key={`${row.id}-${row.reply}-${row.you}-${row.judge}`}>
                <Td className={firstCell}>
                  {row.href === undefined ? (
                    <span className="font-semibold">{row.reply}</span>
                  ) : (
                    <Link
                      className="hover:text-ring font-semibold"
                      href={row.href}
                    >
                      {row.reply}
                    </Link>
                  )}
                </Td>
                <Td>{row.on}</Td>
                <Td>{row.you}</Td>
                <Td className={lastCell}>{row.judge}</Td>
              </Tr>
            ))}
          </TBody>
        </DataTable>
      )}
    </Panel>
  );
}

/** What to do when there is no calibration report to show. */
export function NoCalibration() {
  return (
    <Panel
      className="flex-[2_1_560px]"
      tip={{ content: kappaTip, label: "How to read agreement" }}
      title="Agreement with your rubric scores"
    >
      <div className="text-[13px]">
        <p className="font-semibold">No calibration report yet.</p>
        <p className="text-muted-foreground mt-1">
          A calibration report shows how far the judge agrees with your own
          grades. To make one:
        </p>
        <ol className="text-muted-foreground mt-2 flex list-decimal flex-col gap-1.5 pl-5">
          <li>
            Make a sample from a finished sweep with{" "}
            <code className="font-mono text-xs">
              npm --prefix agent run calibration-sample -- &lt;sweep id&gt;
            </code>
            .
          </li>
          <li>Grade it below, under make eval-dashboard-dev.</li>
          <li>
            Run{" "}
            <code className="font-mono text-xs">
              make eval SWEEP=calibration
            </code>
            . The judge grades the same replies, and the report shows where it
            agrees with you.
          </li>
        </ol>
      </div>
    </Panel>
  );
}
