import { CompareItemDetail } from "@/components/compare-item-detail";
import {
  type CompareTraining,
  SaveFixedButton,
} from "@/components/compare-pair-controls";
import { AutoSubmitForm } from "@/components/filter-form";
import { FilterSelect } from "@/components/filter-select";
import { Folded } from "@/components/folded";
import { Panel } from "@/components/panel";
import { SegmentedLinks } from "@/components/segmented";
import { ShortList } from "@/components/short-list";
import {
  type ComparedItem,
  type CompareQuery,
  type FilterOptions,
  filterParams,
  type ItemOutcome,
  itemOutcomeLabel,
  itemOutcomes,
  outcomeColumnHead,
  outcomeColumnLabels,
  worstFirst,
} from "@/lib/reports/compare.ts";
import { expectLabel, itemTitle } from "@/lib/reports/item-view.ts";
import type { SetupReport } from "@/lib/reports/sweep-types.ts";
import { compareHref, sweepHref } from "@/lib/reports/sweep-view.ts";

const rowClass =
  "grid min-w-0 flex-1 grid-cols-2 items-center gap-2 pr-2 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,0.8fr)_minmax(0,2fr)]";

/** How many items show before "Show all". */
const shortTab = 10;

const emptyText: Record<ItemOutcome, string> = {
  "both-fail": "No item fails on both sides.",
  "both-pass": "No item passes on both sides.",
  broke: "No item broke from A to B.",
  fixed: "No item was fixed from A to B.",
};

function Row({
  a,
  b,
  outcome,
  pair,
  training,
}: {
  a: SetupReport;
  b: SetupReport;
  outcome: ItemOutcome;
  pair: ComparedItem;
  training?: CompareTraining;
}) {
  const labels = outcomeColumnLabels(pair, outcome);
  return (
    <li className="border-line border-t py-1 first:border-t-0">
      <Folded
        contentClassName="gap-0 pt-2 pb-4 sm:pl-6"
        summary={
          <span className={rowClass}>
            <span className="min-w-0 truncate">
              {itemTitle({ itemId: pair.itemId, kind: pair.kind })}
              {pair.repeat > 1 ? (
                <span className="text-muted-foreground text-sm font-normal">
                  {" "}
                  repeat {pair.repeat}
                </span>
              ) : null}
            </span>
            <span className="text-muted-foreground hidden truncate font-normal sm:block">
              {pair.person}
            </span>
            <span className="text-muted-foreground min-w-0 truncate font-normal">
              {labels.length > 0 ? labels.join(", ") : "—"}
            </span>
          </span>
        }
        tall
      >
        <CompareItemDetail
          a={a}
          b={b}
          outcome={outcome}
          pair={pair}
          training={training}
        />
      </Folded>
    </li>
  );
}

/**
 * The items both setups ran, in tabs by what happened to them: broke, fixed,
 * both fail, and both pass. Each row opens to show what both setups wrote, side by side.
 * The person, item type, and kind of message filters are in the address.
 */
export function CompareItems({
  a,
  b,
  counts,
  options,
  outcome,
  pairs,
  query,
  sweepId,
  training,
}: {
  a: SetupReport;
  b: SetupReport;
  counts: Record<ItemOutcome, number>;
  options: FilterOptions;
  /** The tab that is open. */
  outcome: ItemOutcome;
  /** The items under the open tab, after the filters. */
  pairs: readonly ComparedItem[];
  query: CompareQuery;
  /** The sweep in the route, which is A's. */
  sweepId: string;
  training?: CompareTraining;
}) {
  const filtered = ["person", "kind", "expect"].some((name) =>
    Object.hasOwn(filterParams(query), name)
  );
  const hrefFor = (next: ItemOutcome) =>
    compareHref(sweepId, a.setupId, b.setupId, {
      ...filterParams({ ...query, outcome: next }),
      bsweep: query.bsweep,
    });
  return (
    <section aria-label="Items" className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <SegmentedLinks
          active={outcome}
          items={itemOutcomes.map((key) => ({
            count: counts[key],
            href: hrefFor(key),
            key,
            label: itemOutcomeLabel[key],
          }))}
          label="Which items"
        />
        <div className="flex flex-wrap items-center gap-2">
          <AutoSubmitForm
            action={`${sweepHref(sweepId)}/compare`}
            key={`${outcome}|${query.person ?? ""}|${query.kind ?? ""}|${query.expect ?? ""}`}
            scroll={false}
          >
            <input name="a" type="hidden" value={a.setupId} />
            <input name="b" type="hidden" value={b.setupId} />
            {query.bsweep === undefined ? null : (
              <input name="bsweep" type="hidden" value={query.bsweep} />
            )}
            <input name="outcome" type="hidden" value={outcome} />
            <FilterSelect
              hideLabel
              label="Person"
              name="person"
              options={[
                { label: "Every person", value: "" },
                ...options.people.map((person) => ({
                  label: person,
                  value: person,
                })),
              ]}
              value={query.person ?? ""}
            />
            <FilterSelect
              hideLabel
              label="Kind of item"
              name="kind"
              options={[
                { label: "Every kind of item", value: "" },
                ...options.kinds.map((kind) => ({
                  label: expectLabel(kind),
                  value: kind,
                })),
              ]}
              value={query.kind ?? ""}
            />
            {options.expects.length === 0 ? null : (
              <FilterSelect
                hideLabel
                label="Kind of message"
                name="expect"
                options={[
                  { label: "Every kind of message", value: "" },
                  ...options.expects.map((expect) => ({
                    label: expectLabel(expect),
                    value: expect,
                  })),
                ]}
                value={query.expect ?? ""}
              />
            )}
          </AutoSubmitForm>
          {training === undefined ? null : (
            <SaveFixedButton training={training} />
          )}
        </div>
      </div>
      <Panel>
        {pairs.length === 0 ? (
          <p className="text-muted-foreground">
            {filtered ? "No item matches these filters." : emptyText[outcome]}
          </p>
        ) : (
          <div>
            <div className="text-muted-foreground flex h-8 items-center gap-2 text-sm">
              <span className="w-4 flex-none" />
              <span className={rowClass}>
                <span>Item</span>
                <span className="hidden sm:block">Person</span>
                <span>{outcomeColumnHead[outcome]}</span>
              </span>
            </div>
            <ShortList
              // Another tab or filter starts short again.
              key={`${outcome}|${query.person ?? ""}|${query.kind ?? ""}|${query.expect ?? ""}`}
              limit={shortTab}
              rows={worstFirst(pairs).map((pair) => (
                <Row
                  a={a}
                  b={b}
                  key={pair.key}
                  outcome={outcome}
                  pair={pair}
                  training={training}
                />
              ))}
            />
          </div>
        )}
      </Panel>
    </section>
  );
}
