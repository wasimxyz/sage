import {
  CheckAgreementPanel,
  DisagreementPanel,
  KappaPanel,
  NoCalibration,
} from "@/components/judge-agreement";
import { GradePanel, PlantedProblems } from "@/components/judge-panels";
import { PageHeader } from "@/components/page-header";
import { PanelRow } from "@/components/panel";
import { ReportProblem } from "@/components/report-problem";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import type { CalibrationReport } from "@/lib/reports/calibration-report.ts";
import { formatDay } from "@/lib/reports/format.ts";
import type {
  DisagreementRow,
  JudgeCheckEntry,
} from "@/lib/reports/judge-view.ts";

const tip =
  "Every score in this app comes from a cloud judge. This page shows how far to trust it. Before every sweep, the judge grades replies with known problems and replies with none. If it misses a problem or flags a clean reply, the sweep stops before it uses any time.";

/**
 * How far to trust the judge: the judge check of the last sweeps, how closely
 * its scores follow yours, and the way to grade more replies.
 */
export function JudgePage({
  canGrade,
  disagreements,
  gradeProgress,
  history,
  judge,
  problem,
  report,
}: {
  /** Grading saves only under `next dev`. Anywhere else the way into it is left out. */
  canGrade: boolean;
  disagreements: readonly DisagreementRow[];
  gradeProgress?: { done: number; total: number };
  history: readonly JudgeCheckEntry[];
  /** The judge, named with where it ran. Missing when no report or sweep names one. */
  judge?: string;
  /** Why a calibration report could not be read, when none could. */
  problem?: { kind: "invalid" | "unsupported"; message: string };
  report?: CalibrationReport;
}) {
  const facts = [
    judge,
    report === undefined || report.generatedAt.length === 0
      ? undefined
      : `Calibrated ${formatDay(report.generatedAt)}`,
  ].filter((fact): fact is string => fact !== undefined);
  const nothing =
    history.length === 0 &&
    report === undefined &&
    problem === undefined &&
    !canGrade;
  return (
    <>
      <PageHeader
        facts={facts}
        tip={{ content: tip, label: "About judge trust" }}
        title="Judge trust"
      />
      {problem === undefined ? null : (
        <ReportProblem
          kind={problem.kind}
          message={problem.message}
          what="calibration report"
        />
      )}
      {nothing ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No judge check yet</EmptyTitle>
            <EmptyDescription>
              Every sweep starts with one, and its result shows here.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : null}
      <PanelRow>
        <PlantedProblems history={history} />
        {report === undefined ? null : <KappaPanel report={report} />}
        {report === undefined && canGrade ? <NoCalibration /> : null}
      </PanelRow>
      {report === undefined ? null : (
        <PanelRow>
          <CheckAgreementPanel report={report} />
          <DisagreementPanel rows={disagreements} />
        </PanelRow>
      )}
      {canGrade ? <GradePanel progress={gradeProgress} /> : null}
    </>
  );
}
