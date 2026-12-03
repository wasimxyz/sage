import { DataTable, TBody, Td, THead, Th, Tr } from "@/components/data-table";
import { Meter } from "@/components/meter";
import { Panel } from "@/components/panel";
import { formatScore } from "@/lib/reports/format.ts";
import { type BreakdownRow, mostFailing } from "@/lib/reports/setup-view.ts";
import { cn } from "@/lib/utils";

const firstCol = "w-[84px] sm:w-[110px]";
const countCol = "w-[44px] sm:w-[60px]";
const failureCol = "w-[56px] sm:w-[70px]";

/** The sentence under a table: the rows that fail most. */
function leaderNote(
  rows: readonly BreakdownRow[],
  unit: string
): string | undefined {
  const marked = mostFailing(rows);
  const leaders = rows.filter((row) => marked.has(row.key));
  const [first] = leaders;
  if (first === undefined) {
    return;
  }
  if (leaders.length === 1) {
    return `Most failures: ${first.label}, ${first.failures} in ${first.n} ${unit}.`;
  }
  return `Most failures: ${leaders.map((row) => row.label).join(", ")}, ${first.failures} each.`;
}

/**
 * A table of kinds of message or of people: how many replies or items, the
 * rubric mean, and the failures. The rows that fail most are red.
 */
export function BreakdownPanel({
  countLabel,
  firstLabel,
  rows,
  tip,
  title,
  unit,
}: {
  /** The head of the count column: "Replies" or "Items". */
  countLabel: string;
  /** The head of the first column: "Kind" or "Person". */
  firstLabel: string;
  rows: readonly BreakdownRow[];
  tip: { content: string; label: string };
  title: string;
  /** What `n` counts, for the sentence under the table: "replies" or "items". */
  unit: string;
}) {
  const marked = mostFailing(rows);
  const note = leaderNote(rows, unit);
  return (
    <Panel className="flex-[1_1_460px]" tip={tip} title={title}>
      {rows.length === 0 ? (
        <p className="text-muted-foreground text-[13px]">
          This report has nothing to group.
        </p>
      ) : (
        <DataTable className="table-fixed" minWidth={0}>
          <THead>
            <Tr className="hover:bg-transparent">
              <Th className={cn(firstCol, "text-faint font-normal")}>
                {firstLabel}
              </Th>
              <Th className={cn(countCol, "text-faint text-right font-normal")}>
                {countLabel}
              </Th>
              <Th className="text-faint pl-3 font-normal">Rubric mean</Th>
              <Th
                className={cn(failureCol, "text-faint text-right font-normal")}
              >
                Failures
              </Th>
            </Tr>
          </THead>
          <TBody>
            {rows.map((row) => (
              <Tr className="border-0" key={row.key}>
                <Th
                  className="text-foreground truncate py-1.5 text-[13px] font-normal"
                  scope="row"
                  title={row.label}
                >
                  {row.label}
                </Th>
                <Td className="text-muted-foreground py-1.5 text-right tabular-nums">
                  {row.n}
                </Td>
                <Td className="py-1.5 pl-3">
                  {row.rubricMean === null ? (
                    <span className="text-faint">none</span>
                  ) : (
                    <span className="flex items-center gap-2">
                      <Meter
                        className="w-[72px] sm:w-[120px]"
                        value={row.rubricMean}
                      />
                      <span className="tabular-nums">
                        {formatScore(row.rubricMean)}
                      </span>
                    </span>
                  )}
                </Td>
                <Td
                  className={cn(
                    "py-1.5 text-right tabular-nums",
                    marked.has(row.key) && "text-fail font-bold"
                  )}
                >
                  {row.failures}
                </Td>
              </Tr>
            ))}
          </TBody>
        </DataTable>
      )}
      {note === undefined ? null : (
        <p className="text-muted-foreground mt-1.5 text-xs">{note}</p>
      )}
    </Panel>
  );
}
