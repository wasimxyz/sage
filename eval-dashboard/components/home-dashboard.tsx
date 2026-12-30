import type { ReactNode } from "react";
import { AllSweepsTable } from "@/components/all-sweeps-table";
import { PageHeader } from "@/components/page-header";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import type { ListedSweep } from "@/lib/reports/must-pass.ts";
import { pageOf } from "@/lib/reports/overview-view.ts";

const sweepsPerPage = 10;

const sweepsTip =
  "A sweep is one run of make eval. Each combination of models, prompts, and settings it tries is a setup.";

/** The home page: where each model passes and fails, then every sweep, newest first, ten to a page. */
export function HomeDashboard({
  models,
  page: asked,
  sweeps,
}: {
  /** The card above the table, on where each model passes and fails. */
  models: ReactNode;
  /** The page in the address, from 1. */
  page?: string;
  sweeps: readonly ListedSweep[];
}) {
  const {
    items: rows,
    page,
    pages,
    start,
  } = pageOf(sweeps, asked, sweepsPerPage);
  return (
    <>
      <PageHeader
        tip={{ content: sweepsTip, label: "About sweeps" }}
        title="Sweeps"
      />
      {sweeps.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No sweeps yet</EmptyTitle>
            <EmptyDescription>
              Run make eval to write one, or set BLOB_READ_WRITE_TOKEN so this
              app can read sage-evals/ from Vercel Blob. Without a token it
              looks in agent/evals/reports.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          {models}
          <AllSweepsTable
            count={
              pages > 1
                ? `${start + 1}–${start + rows.length} of ${sweeps.length}`
                : undefined
            }
            page={page}
            pages={pages}
            rows={rows}
          />
        </>
      )}
    </>
  );
}
