import Link from "next/link";
import { AutoSubmitForm } from "@/components/filter-form";
import { FilterSelect } from "@/components/filter-select";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { AcceptButton } from "@/components/training-buttons";
import { Card } from "@/components/ui/card";
import { formatScore } from "@/lib/reports/format.ts";
import { expectLabel, itemShortId } from "@/lib/reports/item-view.ts";
import { itemHref } from "@/lib/reports/sweep-view.ts";
import type { Suggestion } from "@/lib/reports/training.ts";

const tip =
  "Replies that scored 4 or 5 on every rubric item and failed no check. Accept the ones you agree with to add them as good examples.";

/** The most replies the page lists at once. */
export const suggestionLimit = 50;

export interface SuggestionRow extends Suggestion {
  /** The setup's name. */
  setup: string;
}

/**
 * The replies of one sweep that scored 4 or 5 on every rubric item and failed no check, each
 * with a button that adds it as a good example.
 */
export function SuggestedView({
  disabledReason,
  rows,
  setupOptions,
  sweepId,
  sweepOptions,
  setupId,
}: {
  disabledReason?: string;
  rows: readonly SuggestionRow[];
  setupId: string;
  setupOptions: readonly { label: string; value: string }[];
  sweepId: string;
  sweepOptions: readonly { label: string; value: string }[];
}) {
  const shown = rows.slice(0, suggestionLimit);
  return (
    <>
      <PageHeader
        actions={
          <AutoSubmitForm
            action="/training"
            key={`${sweepId}|${setupId}`}
            scroll={false}
          >
            <input name="view" type="hidden" value="suggested" />
            <FilterSelect
              label="Sweep"
              name="sweep"
              options={sweepOptions}
              value={sweepId}
            />
            <FilterSelect
              label="Setup"
              name="setup"
              options={setupOptions}
              value={setupId}
            />
          </AutoSubmitForm>
        }
        crumbs={[
          { href: "/training", label: "Training data" },
          { label: "Suggested replies" },
        ]}
        meta={
          <span>
            {rows.length === 1 ? "1 reply" : `${rows.length} replies`}
            {rows.length > suggestionLimit
              ? `, the first ${suggestionLimit} shown`
              : ""}
          </span>
        }
        tip={{ content: tip, label: "About suggestions" }}
        title="Suggested replies"
      />
      {shown.length === 0 ? (
        <Panel>
          <p className="text-muted-foreground text-[13px]">
            No reply of this sweep is left to suggest. Each has a score under 4,
            a failed check, or a mark already.
          </p>
        </Panel>
      ) : (
        <ul className="flex flex-col gap-3">
          {shown.map((row) => (
            <li key={`${row.setupId}-${row.itemId}-${row.repeat}-${row.turn}`}>
              <Card className="flex-row flex-wrap items-start justify-between gap-x-6 gap-y-3 px-[22px] py-4">
                <div className="min-w-0 flex-[1_1_420px]">
                  <div className="text-faint text-xs">
                    <Link
                      className="text-foreground hover:text-ring text-[13px] font-semibold"
                      href={itemHref(row.sweepId, row.setupId, row)}
                    >
                      {itemShortId(row.itemId)}
                    </Link>{" "}
                    {row.person}
                    {row.expect.length > 0
                      ? `, ${expectLabel(row.expect)}`
                      : ""}
                    {", "}
                    {row.setup}
                    {", rubric mean "}
                    {formatScore(row.rubricMean)}
                  </div>
                  <p className="mt-1.5 line-clamp-4 font-serif text-base leading-[1.55] whitespace-pre-wrap">
                    {row.reply}
                  </p>
                </div>
                <AcceptButton
                  disabledReason={disabledReason}
                  itemId={row.itemId}
                  repeat={row.repeat}
                  setupId={row.setupId}
                  sweepId={row.sweepId}
                  turn={row.turn}
                />
              </Card>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
