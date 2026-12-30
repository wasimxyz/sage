import { AllSweepsTable } from "@/components/all-sweeps-table";
import { AutoSubmitForm } from "@/components/filter-form";
import { FilterSelect } from "@/components/filter-select";
import { LatestSweep, NoSweeps } from "@/components/latest-sweep";
import { OlderRuns } from "@/components/older-runs";
import { PageHeader } from "@/components/page-header";
import { SetupHistory } from "@/components/setup-history";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import type { ListedSweep } from "@/lib/reports/must-pass.ts";
import {
  dateRanges,
  filterSweeps,
  parseDateRange,
  sweepFileOptions,
} from "@/lib/reports/overview-view.ts";
import { sweepLabels } from "@/lib/reports/sweep-view.ts";
import type { RunSummary } from "@/lib/reports/types.ts";

export interface OverviewSearch {
  dates?: string;
  embed?: string;
  file?: string;
  /** The page of the All sweeps table, from 1. */
  page?: string;
  setup?: string;
  setupfile?: string;
}

const sweepsTip =
  "A sweep is one run of make eval. It tries every combination of the models, prompts, and settings in its sweep file. Each combination is a setup.";

/** The file the lines of one setup are for when the address names none: the one with the most sweeps, the newest first on a tie. */
function busiestFile(
  files: readonly { count: number; key: string }[]
): string | undefined {
  let best: { count: number; key: string } | undefined;
  for (const file of files) {
    if (best === undefined || file.count > best.count) {
      best = file;
    }
  }
  return best?.key;
}

/** The home page: the latest sweep, one setup across sweeps, every sweep, and the older runs. */
export function HomeDashboard({
  now,
  runs,
  search,
  sweeps,
}: {
  now: Date;
  runs: RunSummary[];
  search: OverviewSearch;
  sweeps: ListedSweep[];
}) {
  if (runs.length === 0 && sweeps.length === 0) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyTitle>No eval reports yet</EmptyTitle>
          <EmptyDescription>
            Upload files with make eval-upload, or set BLOB_READ_WRITE_TOKEN so
            this app can read sage-evals/ from Vercel Blob. Without a token it
            looks in agent/evals/reports.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  if (sweeps.length === 0) {
    return (
      <>
        <PageHeader
          tip={{ content: sweepsTip, label: "About sweeps" }}
          title="Sweeps"
        />
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No sweeps yet</EmptyTitle>
            <EmptyDescription>
              Run make eval to write one. The runs from before sweeps are below.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
        <OlderRuns embed={search.embed} runs={runs} />
      </>
    );
  }

  const files = sweepFileOptions(sweeps);
  const file = files.some((option) => option.key === search.file)
    ? search.file
    : undefined;
  const range = parseDateRange(search.dates);
  const visible = filterSweeps(sweeps, { file, now, range });
  const labels = sweepLabels(sweeps);
  const [latest] = visible;
  const historyFile = files.some((option) => option.key === search.setupfile)
    ? search.setupfile
    : busiestFile(files);
  const hidden = (names: readonly (keyof OverviewSearch)[]) => {
    const fields: Record<string, string> = {};
    for (const name of names) {
      const value = search[name];
      if (value !== undefined && value.length > 0) {
        fields[name] = value;
      }
    }
    return fields;
  };

  return (
    <>
      <PageHeader
        actions={
          <AutoSubmitForm
            action="/"
            key={`${file ?? ""}|${range}`}
            scroll={false}
          >
            {Object.entries(hidden(["setup", "setupfile", "embed"])).map(
              ([name, value]) => (
                <input key={name} name={name} type="hidden" value={value} />
              )
            )}
            <FilterSelect
              label="Sweep file"
              name="file"
              options={[
                { label: "All", value: "" },
                ...files.map((option) => ({
                  label: option.key,
                  value: option.key,
                })),
              ]}
              value={file ?? ""}
            />
            <FilterSelect
              label="Dates"
              name="dates"
              options={dateRanges.map((option) => ({
                label: option.label,
                value: option.key,
              }))}
              value={range}
            />
          </AutoSubmitForm>
        }
        tip={{ content: sweepsTip, label: "About sweeps" }}
        title="Sweeps"
      />

      {latest === undefined ? (
        <NoSweeps />
      ) : (
        <LatestSweep item={latest} label={labels.get(latest.id) ?? latest.id} />
      )}

      <SetupHistory
        choice={{
          file: historyFile,
          hidden: hidden(["file", "dates", "page", "embed"]),
          setup: search.setup,
        }}
        files={files}
        items={sweeps}
      />

      <AllSweepsTable
        items={visible}
        page={search.page}
        query={hidden(["file", "dates", "setup", "setupfile", "embed"])}
        total={sweeps.length}
      />

      {runs.length > 0 ? <OlderRuns embed={search.embed} runs={runs} /> : null}
    </>
  );
}
