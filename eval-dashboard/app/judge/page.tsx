import type { Metadata } from "next";

import { JudgePage } from "@/components/judge-page";
import { loadDisagreements } from "@/lib/judge-data.ts";
import { loadCalibrationReports, loadSweepList } from "@/lib/load-reports";
import {
  judgeCheckHistory,
  judgeText,
  newestSweepJudge,
} from "@/lib/reports/judge-view.ts";
import { loadGradeProgress } from "@/lib/sidebar-data.ts";

export const metadata: Metadata = { title: "Judge trust · Sage evals" };

export default async function Page() {
  const [sweeps, reports, gradeProgress] = await Promise.all([
    loadSweepList(),
    loadCalibrationReports(),
    loadGradeProgress(),
  ]);
  // The newest report that reads. One that does not read has no date, so it
  // sorts last, and the page names it only when no report reads.
  const newest = reports.find((entry) => entry.outcome.kind === "ok");
  const report =
    newest?.outcome.kind === "ok" ? newest.outcome.value : undefined;
  const unread = reports.find((entry) => entry.outcome.kind !== "ok")?.outcome;
  const judge = report?.judge ?? newestSweepJudge(sweeps);
  return (
    <JudgePage
      canGrade={process.env.NODE_ENV === "development"}
      disagreements={
        report === undefined ? [] : await loadDisagreements(report)
      }
      gradeProgress={gradeProgress}
      history={judgeCheckHistory(sweeps)}
      judge={judge === undefined ? undefined : judgeText(judge)}
      problem={
        report === undefined && unread !== undefined && unread.kind !== "ok"
          ? { kind: unread.kind, message: unread.message }
          : undefined
      }
      report={report}
    />
  );
}
