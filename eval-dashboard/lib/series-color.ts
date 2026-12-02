import { seriesColorCount } from "./reports/sweep-view.ts";

/** The CSS colour of a 0-based series index, from `--series-1` to `--series-6`. A seventh series repeats the first colour. */
export function seriesColor(index: number): string {
  const position =
    ((Math.floor(index) % seriesColorCount) + seriesColorCount) %
    seriesColorCount;
  return `var(--series-${position + 1})`;
}
