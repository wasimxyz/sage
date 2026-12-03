import { formatScore } from "./format.ts";
import { expectLabel, itemKey, itemShortId } from "./item-view.ts";
import { repliesOf } from "./reader-view.ts";
import type { SetupReport, SweepAxes } from "./sweep-types.ts";
import { itemHref, setupLabel, varyingDimensions } from "./sweep-view.ts";
import {
  markSourceLabel,
  markTypeLabel,
  replyRubricMean,
  type TrainingMark,
} from "./training.ts";

// What the Training page's table of marks shows for each mark, built from the
// mark and the report it points at.

/** The reports and sweep axes the table reads. A report that is missing leaves its rows without a setup name. */
export interface MarkLookup {
  axes: (sweepId: string) => SweepAxes;
  report: (sweepId: string, setupId: string) => SetupReport | undefined;
}

export interface MarkRow {
  /** "companion-v1", or "companion-v1 over baseline" for a compare pair. */
  from: string;
  /** True when the report no longer holds the reply. */
  gone: boolean;
  /** Where the reply is in the Reader. */
  href: string;
  id: string;
  /** The item's short id. */
  item: string;
  /** "Venting". */
  kind: string;
  /** The person, and the exchange when the item has more than one reply. */
  person: string;
  /** The mean of the reply's rubric scores. */
  rubric: string;
  source: string;
  type: TrainingMark["type"];
  typeLabel: string;
}

function setupText(
  lookup: MarkLookup,
  sweepId: string,
  setupId: string
): string {
  const report = lookup.report(sweepId, setupId);
  return report === undefined
    ? setupId
    : setupLabel(report.setup, varyingDimensions(lookup.axes(sweepId)));
}

export function markRows(
  marks: readonly TrainingMark[],
  lookup: MarkLookup
): MarkRow[] {
  return marks.map((mark) => {
    const report = lookup.report(mark.sweepId, mark.setupId);
    const key = itemKey(mark);
    const item = report?.items.find((candidate) => itemKey(candidate) === key);
    const replies = item === undefined ? [] : repliesOf(item);
    const reply = replies.find(
      (candidate) => candidate.turn.position === mark.turn
    );
    const from = setupText(lookup, mark.sweepId, mark.setupId);
    const { against } = mark;
    return {
      from:
        against === undefined
          ? from
          : `${from} over ${setupText(lookup, against.sweepId, against.setupId)}`,
      gone: reply === undefined,
      href: itemHref(mark.sweepId, mark.setupId, mark),
      id: mark.id,
      item: itemShortId(mark.itemId),
      kind: mark.expect.length > 0 ? expectLabel(mark.expect) : "—",
      person:
        reply !== undefined && replies.length > 1
          ? `${mark.person}, exchange ${reply.exchange}`
          : mark.person,
      rubric: formatScore(
        reply === undefined ? null : replyRubricMean(reply.turn)
      ),
      source: markSourceLabel(mark),
      type: mark.type,
      typeLabel: markTypeLabel[mark.type],
    };
  });
}
