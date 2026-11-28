import { formatSidebarAge } from "./format-date.ts";

export interface AgeGroup<T> {
  /** What heads the group in the sidebar, such as Today or 2 weeks ago. */
  label: string;
  rows: T[];
}

/**
 * Splits a sidebar list into groups that share a heading from
 * `formatSidebarAge`, such as Today, 2 weeks ago, or 3 months ago. `dayOf`
 * gives a row's calendar day, `yyyy-MM-dd`. The lists come newest first, so
 * the groups do too, and each label heads one group even if the rows were out
 * of order.
 */
export function groupByAge<T>(
  rows: readonly T[],
  dayOf: (row: T) => string,
  now: Date
): AgeGroup<T>[] {
  const groups = new Map<string, AgeGroup<T>>();
  for (const row of rows) {
    const label = formatSidebarAge(dayOf(row), now);
    const group = groups.get(label);
    if (group === undefined) {
      groups.set(label, { label, rows: [row] });
    } else {
      group.rows.push(row);
    }
  }
  return [...groups.values()];
}
