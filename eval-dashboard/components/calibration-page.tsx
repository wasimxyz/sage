import { GradingForm } from "@/components/grading-form";
import { PageHeader } from "@/components/page-header";
import { SegmentedLinks } from "@/components/segmented";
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

const tip =
  "Grade a sample of replies yourself. The judge never sees your grades. They only measure how far to trust it. Answers save as you go.";

/** The grading form, where grades save. A build that only reads reports says so instead. */
export function CalibrationPage({ sample }: { sample?: string }) {
  const canGrade = process.env.NODE_ENV === "development";
  return (
    <>
      <PageHeader
        crumbs={[
          { href: "/judge", label: "Judge trust" },
          { label: "Grade by hand" },
        ]}
        facts={
          canGrade
            ? [
                "Each answer saves to agent/evals/content/calibration/grades.jsonl",
              ]
            : undefined
        }
        tip={{ content: tip, label: "About grading" }}
        title="Grade by hand"
      />
      {canGrade ? (
        <Grading sample={sample} />
      ) : (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>Replies are graded on your own Mac</EmptyTitle>
            <EmptyDescription>
              This copy of the dashboard only reads reports. Judge trust shows
              how the judge compares with the grades.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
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
        <SegmentedLinks
          active={file}
          items={files.map((name) => ({
            href: `/calibration?sample=${encodeURIComponent(name)}`,
            key: name,
            label: name,
          }))}
          label="Samples"
        />
      ) : (
        <p className="text-muted-foreground font-mono text-xs">{file}</p>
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
