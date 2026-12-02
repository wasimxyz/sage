import {
  CheckAgreementPanel,
  DisagreementPanel,
  KappaPanel,
  NoCalibration,
} from "@/components/judge-agreement";
import { GradePanel, PlantedProblems } from "@/components/judge-panels";
import { PageHeader } from "@/components/page-header";
import { ReportProblem } from "@/components/report-problem";
import type { CalibrationReport } from "@/lib/reports/calibration-report.ts";
import { formatDay } from "@/lib/reports/format.ts";
import type {
  DisagreementRow,
  JudgeCheckEntry,
} from "@/lib/reports/judge-view.ts";

const tip =
  "Every score in this app comes from a cloud judge. This page shows how far to trust it: whether it catches planted problems, and how often it agrees with your own grades.";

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
  return (
    <>
      <PageHeader
        meta={
          facts.length === 0
            ? undefined
            : facts.map((fact) => <span key={fact}>{fact}</span>)
        }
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
      <section className="flex flex-wrap gap-5">
        <PlantedProblems history={history} />
        {report === undefined ? (
          <NoCalibration />
        ) : (
          <KappaPanel report={report} />
        )}
      </section>
      {report === undefined ? null : (
        <section className="flex flex-wrap gap-5">
          <CheckAgreementPanel report={report} />
          <DisagreementPanel rows={disagreements} />
        </section>
      )}
      <GradePanel canGrade={canGrade} progress={gradeProgress} />
    </>
  );
}
