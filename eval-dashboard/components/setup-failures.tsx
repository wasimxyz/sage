import Link from "next/link";
import { Chip, TierChip } from "@/components/chip";
import { DataTable, TBody, Td, THead, Th, Tr } from "@/components/data-table";
import { AutoSubmitForm } from "@/components/filter-form";
import { FilterSelect } from "@/components/filter-select";
import { Folded } from "@/components/folded";
import { Panel } from "@/components/panel";
import { RowBar } from "@/components/row-bar";
import { ScrollTo } from "@/components/scroll-to";
import { expectLabel } from "@/lib/reports/item-view.ts";
import {
  checkAnchor,
  type FailureGroup,
  type FailureRow,
  type FailuresView,
  type FailureTab,
  failureTabLabel,
  failureTabs,
  type ItemRow,
} from "@/lib/reports/setup-view.ts";
import { cn } from "@/lib/utils";

/** One failure on one line. The whole line opens the reply. */
function FailureLine({ row }: { row: FailureRow }) {
  return (
    <Link
      className="hover:bg-row-hover focus-visible:ring-ring/50 flex h-8 items-center gap-2 rounded-lg pr-2 pl-6 outline-none focus-visible:ring-3"
      href={row.href}
    >
      <span
        className="min-w-0 flex-1 truncate font-semibold sm:w-56 sm:flex-none"
        title={row.title}
      >
        {row.title}
      </span>
      <span className="text-muted-foreground max-w-32 min-w-0 truncate sm:w-44 sm:max-w-none sm:flex-none">
        {row.person} · {expectLabel(row.kind)}
      </span>
      <span
        className="text-muted-foreground hidden min-w-0 flex-1 truncate sm:block"
        title={row.reason}
      >
        {row.reason}
      </span>
    </Link>
  );
}

/** One check that failed: a row with its rate, which opens to list the failures. */
function CheckGroup({ group, open }: { group: FailureGroup; open: boolean }) {
  return (
    <li
      className="border-line scroll-mt-6 border-t py-1 first:border-t-0"
      id={checkAnchor(group.id)}
    >
      <Folded
        contentClassName="gap-0 pt-0 pb-2"
        defaultOpen={open}
        summary={
          <>
            <span className="min-w-0 flex-1 sm:w-60 sm:flex-none sm:truncate">
              {group.label}
            </span>
            <span
              className={cn(
                "w-24 flex-none",
                group.tier !== "hard" && "hidden sm:block"
              )}
            >
              <TierChip tier={group.tier} />
            </span>
            <span className="hidden min-w-0 flex-1 md:block">
              <RowBar
                className="max-w-80"
                tick={group.median}
                tone="rate"
                value={group.rate}
              />
            </span>
            <span className="text-muted-foreground flex-none pr-2 text-right font-normal tabular-nums sm:flex-1 md:flex-none">
              <span className="text-foreground font-semibold">
                {group.failures}
              </span>{" "}
              of {group.graded}
            </span>
          </>
        }
        tall
      >
        {group.rows.map((row) => (
          <FailureLine
            key={`${row.itemId}#${row.repeat}#${row.exchange}`}
            row={row}
          />
        ))}
      </Folded>
    </li>
  );
}

function ItemTable({ rows }: { rows: readonly ItemRow[] }) {
  return (
    <DataTable minWidth={640}>
      <THead>
        <Tr className="hover:bg-transparent">
          <Th scope="col">Item</Th>
          <Th scope="col">Kind</Th>
          <Th scope="col">Failed checks</Th>
          <Th scope="col">Graded</Th>
        </Tr>
      </THead>
      <TBody>
        {rows.map((row) => (
          <Tr key={row.key}>
            <Td>
              <Link
                className="underline-offset-4 hover:underline"
                href={row.href}
              >
                <span className="font-semibold">{row.title}</span>
                <span className="text-muted-foreground">
                  {" "}
                  · {row.person}
                  {row.repeat > 1 ? ` · repeat ${row.repeat}` : ""}
                </span>
              </Link>
            </Td>
            <Td>{expectLabel(row.kind)}</Td>
            <Td className={row.failed > 0 ? "" : "text-muted-foreground"}>
              {row.failed > 0 ? `${row.failed} failed` : "None"}
            </Td>
            <Td>
              {row.status === "graded" ? (
                <span className="text-muted-foreground">Graded</span>
              ) : (
                <Chip tone="warn">Not graded</Chip>
              )}
            </Td>
          </Tr>
        ))}
      </TBody>
    </DataTable>
  );
}

/** The three filters. Each choice goes to the address at once. */
function Filters({
  counts,
  kinds,
  people,
  setupPage,
  view,
}: {
  counts: Record<FailureTab, number>;
  kinds: readonly string[];
  people: readonly string[];
  setupPage: string;
  view: FailuresView;
}) {
  return (
    <AutoSubmitForm
      action={setupPage}
      key={`${view.tab}|${view.person ?? ""}|${view.kind ?? ""}`}
      scroll={false}
    >
      <FilterSelect
        hideLabel
        label="Kind of check"
        name="tab"
        options={failureTabs.map((tab) => ({
          label: `${failureTabLabel[tab]} · ${counts[tab]}`,
          value: tab,
        }))}
        value={view.tab}
      />
      <FilterSelect
        hideLabel
        label="Person"
        name="person"
        options={[
          { label: "Every person", value: "" },
          ...people.map((person) => ({ label: person, value: person })),
        ]}
        value={view.person ?? ""}
      />
      <FilterSelect
        hideLabel
        label="Kind of message"
        name="kind"
        options={[
          { label: "Every kind", value: "" },
          ...kinds.map((kind) => ({ label: expectLabel(kind), value: kind })),
        ]}
        value={view.kind ?? ""}
      />
    </AutoSubmitForm>
  );
}

/** What the header says after "Failures": "38 from 6 checks", or how many items the table lists. */
function countText(
  view: FailuresView,
  groups: readonly FailureGroup[],
  items: number
): string {
  if (view.tab === "items") {
    return `${items} ${items === 1 ? "item" : "items"}`;
  }
  const total = groups.reduce((sum, group) => sum + group.rows.length, 0);
  return `${total} from ${groups.length} ${groups.length === 1 ? "check" : "checks"}`;
}

/**
 * The failed checks of one setup, by check. The view and the filters are in the
 * address. The first check starts open, or the one the address names. "Every
 * item" lists every item, so a reply that passed stays reachable.
 */
export function SetupFailures({
  counts,
  groups,
  items,
  kinds,
  people,
  setupPage,
  view,
}: {
  counts: Record<FailureTab, number>;
  groups: readonly FailureGroup[];
  items: readonly ItemRow[];
  kinds: readonly string[];
  people: readonly string[];
  setupPage: string;
  view: FailuresView;
}) {
  const showItems = view.tab === "items";
  const named = groups.find((group) => group.id === view.check);
  const openId = (named ?? groups[0])?.id;
  const empty = showItems ? items.length === 0 : groups.length === 0;
  return (
    <Panel
      id="failures"
      note={empty ? undefined : countText(view, groups, items.length)}
      right={
        <Filters
          counts={counts}
          kinds={kinds}
          people={people}
          setupPage={setupPage}
          view={view}
        />
      }
      title="Failures"
    >
      {empty ? (
        <p className="text-muted-foreground">
          {showItems ? "No items." : "No failures."}
        </p>
      ) : null}
      {showItems && !empty ? <ItemTable rows={items} /> : null}
      {showItems || empty ? null : (
        <ul>
          {groups.map((group) => (
            // The key holds the open state, so a link to another check opens it.
            <CheckGroup
              group={group}
              key={`${group.id}|${group.id === openId}`}
              open={group.id === openId}
            />
          ))}
        </ul>
      )}
      {named === undefined || showItems ? null : (
        <ScrollTo id={checkAnchor(named.id)} />
      )}
    </Panel>
  );
}
