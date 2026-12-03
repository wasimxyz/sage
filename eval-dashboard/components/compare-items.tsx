import { ChevronRightIcon } from "lucide-react";
import { CompareItemDetail } from "@/components/compare-item-detail";
import {
  type CompareTraining,
  SaveFixedButton,
} from "@/components/compare-pair-controls";
import { AutoSubmitForm } from "@/components/filter-form";
import { FilterSelect } from "@/components/filter-select";
import { Panel } from "@/components/panel";
import { SegmentedLinks } from "@/components/segmented";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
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
} from "@/lib/reports/compare.ts";
import { expectLabel, itemTitle } from "@/lib/reports/item-view.ts";
import type { SetupReport } from "@/lib/reports/sweep-types.ts";
import { compareHref, sweepHref } from "@/lib/reports/sweep-view.ts";

const columns = "sm:grid-cols-[minmax(0,1.3fr)_minmax(0,0.8fr)_minmax(0,2fr)]";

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
    <Collapsible className="group border-line border-t">
      <CollapsibleTrigger
        className={`hover:bg-row-hover grid grid-cols-1 items-center gap-x-2 gap-y-0.5 px-[22px] py-2.5 text-[13px] sm:gap-y-0 ${columns} w-full text-left`}
      >
        <span className="flex min-w-0 items-center gap-1.5 font-semibold">
          <ChevronRightIcon
            aria-hidden="true"
            className="text-faint size-3.5 flex-none transition-transform group-data-[open]:rotate-90"
          />
          <span className="truncate">
            {itemTitle({ itemId: pair.itemId, kind: pair.kind })}
          </span>
          {pair.repeat > 1 ? (
            <span className="text-faint text-xs font-normal">
              repeat {pair.repeat}
            </span>
          ) : null}
        </span>
        <span className="text-subtle-foreground pl-5 sm:pl-0">
          {pair.person}
          <span className="text-faint sm:hidden">
            , {expectLabel(pair.expect ?? pair.kind).toLowerCase()}
          </span>
        </span>
        <span className="text-subtle-foreground pl-5 sm:pl-0">
          {labels.length > 0 ? labels.join(", ") : "—"}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <CompareItemDetail
          a={a}
          b={b}
          outcome={outcome}
          pair={pair}
          training={training}
        />
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * The items both setups ran, in tabs by what happened to them: broke, fixed,
 * both fail, and both pass. Each row opens to show both replies side by side.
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
    <Panel flush>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 px-[22px] pb-3">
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
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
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
      {pairs.length === 0 ? (
        <p className="border-line text-muted-foreground border-t px-[22px] py-4 text-[13px]">
          {filtered ? "No item matches these filters." : emptyText[outcome]}
        </p>
      ) : (
        <div>
          <div
            className={`text-muted-foreground hidden grid-cols-1 gap-x-2 px-[22px] pb-2 text-xs font-medium sm:grid ${columns}`}
          >
            <span className="pl-5">Item</span>
            <span>Person</span>
            <span>{outcomeColumnHead[outcome]}</span>
          </div>
          {pairs.map((pair) => (
            <Row
              a={a}
              b={b}
              key={pair.key}
              outcome={outcome}
              pair={pair}
              training={training}
            />
          ))}
        </div>
      )}
    </Panel>
  );
}
