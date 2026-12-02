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
        <table className="w-full table-fixed border-collapse text-[13px]">
          <thead>
            <tr className="text-faint border-line border-b text-xs">
              <th className={cn(firstCol, "pb-1.5 text-left font-normal")}>
                {firstLabel}
              </th>
              <th className={cn(countCol, "pb-1.5 text-right font-normal")}>
                {countLabel}
              </th>
              <th className="pb-1.5 pl-3 text-left font-normal">Rubric mean</th>
              <th className={cn(failureCol, "pb-1.5 text-right font-normal")}>
                Failures
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr className="h-[30px]" key={row.key}>
                <th
                  className="truncate text-left font-normal"
                  scope="row"
                  title={row.label}
                >
                  {row.label}
                </th>
                <td className="text-muted-foreground text-right tabular-nums">
                  {row.n}
                </td>
                <td className="pl-3">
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
                </td>
                <td
                  className={cn(
                    "text-right tabular-nums",
                    marked.has(row.key) && "text-fail font-bold"
                  )}
                >
                  {row.failures}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {note === undefined ? null : (
        <p className="text-muted-foreground mt-1.5 text-xs">{note}</p>
      )}
    </Panel>
  );
}
