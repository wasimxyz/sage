import Link from "next/link";

import { GradingForm } from "@/components/grading-form";
import { PageHeader } from "@/components/page-header";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  draftFromGrade,
  type GradeDraft,
  gradesBySample,
} from "@/lib/reports/calibration.ts";
import {
  calibrationLocation,
  listSampleFiles,
  readGrades,
  readSample,
} from "@/lib/reports/calibration-store.ts";
import { cn } from "@/lib/utils";

const tip =
  "Grade a sample of replies yourself. The judge never sees your grades. They only measure how far to trust it. Answers save as you go.";

export function CalibrationPage({ sample }: { sample?: string }) {
  return (
    <>
      <PageHeader
        crumbs={[
          { href: "/judge", label: "Judge trust" },
          { label: "Grade by hand" },
        ]}
        meta={
          <span>
            The judge check and the agreement check compare the judge with these
            grades. Each answer saves as you go, to
            agent/evals/content/calibration/grades.jsonl.
          </span>
        }
        tip={{ content: tip, label: "About grading" }}
        title="Grade by hand"
      />
      {process.env.NODE_ENV === "development" ? (
        <Grading sample={sample} />
      ) : (
        <Alert>
          <AlertTitle>
            Grading saves only under make eval-dashboard-dev
          </AlertTitle>
          <AlertDescription>
            This copy of the dashboard was built to read reports. Stop it, then
            run make eval-dashboard-dev from your checkout and open this page
            again.
          </AlertDescription>
        </Alert>
      )}
    </>
  );
}

async function Grading({ sample }: { sample?: string }) {
  const { dir } = calibrationLocation(process.env, process.cwd());
  const files = await listSampleFiles(dir);
  if (files.length === 0) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyTitle>No calibration sample yet</EmptyTitle>
          <EmptyDescription>
            Write one with calibration-sample.ts in agent/scripts/eval. It saves
            sample-*.json in agent/evals/content/calibration.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  const file =
    sample === undefined ? files[0] : files.find((name) => name === sample);
  if (file === undefined) {
    return (
      <Alert variant="destructive">
        <AlertTitle>No such sample</AlertTitle>
        <AlertDescription>
          The calibration folder has no file named {sample}.
        </AlertDescription>
      </Alert>
    );
  }
  const [parsed, grades] = await Promise.all([
    readSample(dir, file),
    readGrades(dir),
  ]);
  if (parsed.kind !== "ok") {
    return (
      <Alert variant="destructive">
        <AlertTitle>Could not read {file}</AlertTitle>
        <AlertDescription>{parsed.message}</AlertDescription>
      </Alert>
    );
  }
  const saved = gradesBySample(grades, parsed.value.sampleId);
  const initial: Record<string, GradeDraft> = {};
  for (const item of parsed.value.items) {
    const grade = saved.get(item.id);
    if (grade !== undefined) {
      initial[item.id] = draftFromGrade(grade);
    }
  }
  return (
    <>
      {files.length > 1 ? (
        <nav
          aria-label="Samples"
          className="flex flex-wrap items-center gap-2 text-[13px]"
        >
          {files.map((name) => (
            <Link
              aria-current={name === file ? "true" : undefined}
              className={cn(
                "rounded-full border px-2.5 py-[3px] font-mono text-xs",
                name === file
                  ? "bg-primary text-primary-foreground border-transparent"
                  : "bg-card text-subtle-foreground hover:bg-muted"
              )}
              href={`/calibration?sample=${encodeURIComponent(name)}`}
              key={name}
            >
              {name}
            </Link>
          ))}
        </nav>
      ) : (
        <p className="text-faint font-mono text-xs">{file}</p>
      )}
      <GradingForm
        initial={initial}
        key={`${file}-${parsed.value.sampleId}`}
        sample={parsed.value}
        sampleFile={file}
      />
    </>
  );
}
