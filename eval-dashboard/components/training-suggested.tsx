import Link from "next/link";
import { AutoSubmitForm } from "@/components/filter-form";
import { FilterSelect } from "@/components/filter-select";
import { Facts, PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { AcceptButton } from "@/components/training-buttons";
import { Card, CardContent } from "@/components/ui/card";
import { formatScore } from "@/lib/reports/format.ts";
import { expectLabel, itemShortId } from "@/lib/reports/item-view.ts";
import { itemHref } from "@/lib/reports/sweep-view.ts";
import type { Suggestion } from "@/lib/reports/training.ts";

const tip =
  "Replies that scored 4 or 5 on every rubric item and failed no check. Accept the ones you agree with, and they become good examples.";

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
  canMark,
  rows,
  setupOptions,
  sweepId,
  sweepOptions,
  setupId,
}: {
  /** Marks save only under `next dev`. Anywhere else the replies can only be read. */
  canMark: boolean;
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
        facts={[
          rows.length === 1 ? "1 reply" : `${rows.length} replies`,
          rows.length > suggestionLimit
            ? `the first ${suggestionLimit} shown`
            : null,
        ]}
        tip={{ content: tip, label: "About suggestions" }}
        title="Suggested replies"
      />
      {shown.length === 0 ? (
        <Panel>
          <p className="text-muted-foreground">
            No reply of this sweep is left to suggest. Each has a score under 4,
            a failed check, or a mark already.
          </p>
        </Panel>
      ) : (
        <ul className="flex flex-col gap-6">
          {shown.map((row) => (
            <li key={`${row.setupId}-${row.itemId}-${row.repeat}-${row.turn}`}>
              <Card>
                <CardContent className="flex flex-wrap items-start justify-between gap-4">
                  <div className="flex min-w-0 flex-[1_1_420px] flex-col gap-2">
                    <p className="text-muted-foreground">
                      <Link
                        className="text-foreground font-semibold underline-offset-4 hover:underline"
                        href={itemHref(row.sweepId, row.setupId, row)}
                      >
                        {itemShortId(row.itemId)}
                      </Link>{" "}
                      <Facts
                        facts={[
                          row.person,
                          row.expect.length > 0
                            ? expectLabel(row.expect)
                            : null,
                          row.setup,
                          `quality score ${formatScore(row.rubricMean)}`,
                        ]}
                      />
                    </p>
                    <p className="line-clamp-4 font-serif text-lg whitespace-pre-wrap">
                      {row.reply}
                    </p>
                  </div>
                  {canMark ? (
                    <AcceptButton
                      itemId={row.itemId}
                      repeat={row.repeat}
                      setupId={row.setupId}
                      sweepId={row.sweepId}
                      turn={row.turn}
                    />
                  ) : null}
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
