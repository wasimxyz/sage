import Link from "next/link";
import { Chip } from "@/components/chip";
import {
  DataTable,
  firstCell,
  lastCell,
  TBody,
  Td,
  THead,
  Th,
  Tr,
} from "@/components/data-table";
import { AutoSubmitForm } from "@/components/filter-form";
import { FilterSelect } from "@/components/filter-select";
import { Panel } from "@/components/panel";
import { SegmentedLinks } from "@/components/segmented";
import { TierBadge } from "@/components/tier-badge";
import { checkLabel } from "@/lib/reports/check-info.ts";
import { expectLabel } from "@/lib/reports/item-view.ts";
import {
  type FailureRow,
  type FailuresView,
  type FailureTab,
  failuresHref,
  failureTabLabel,
  failureTabs,
  type ItemRow,
} from "@/lib/reports/setup-view.ts";
import { cn } from "@/lib/utils";

const tip =
  "Every failed check of this setup. Open a row to read the reply with the judge's reasons. Use J and K to move between failures in the reader.";

function Item({
  detail,
  href,
  title,
}: {
  detail: string;
  href: string;
  title: string;
}) {
  return (
    <>
      <Link className="hover:text-ring font-semibold" href={href}>
        {title}
      </Link>
      <div className="text-faint text-xs">{detail}</div>
    </>
  );
}

function FailureTable({ rows }: { rows: readonly FailureRow[] }) {
  return (
    <DataTable minWidth={900}>
      <THead>
        <Tr className="hover:bg-transparent">
          <Th className={cn(firstCell, "w-[230px]")} scope="col">
            Check
          </Th>
          <Th className="w-[250px]" scope="col">
            Item
          </Th>
          <Th className="w-[100px]" scope="col">
            Kind
          </Th>
          <Th className={lastCell} scope="col">
            Why it failed
          </Th>
        </Tr>
      </THead>
      <TBody>
        {rows.map((row) => (
          <Tr key={`${row.itemId}#${row.repeat}#${row.exchange}#${row.check}`}>
            <Td className={firstCell}>
              <span className="inline-flex items-center gap-2">
                <TierBadge tier={row.tier} />
                {row.checkLabel}
              </span>
            </Td>
            <Td>
              <Item
                detail={`${row.person}${row.exchange === null ? "" : ` · exchange ${row.exchange}`}${row.repeat > 1 ? ` · repeat ${row.repeat}` : ""}`}
                href={row.href}
                title={row.title}
              />
            </Td>
            <Td className="text-subtle-foreground">{expectLabel(row.kind)}</Td>
            <Td className={cn(lastCell, "text-subtle-foreground")}>
              {row.reason.length > 0 ? row.reason : "—"}
            </Td>
          </Tr>
        ))}
      </TBody>
    </DataTable>
  );
}

function ItemTable({ rows }: { rows: readonly ItemRow[] }) {
  return (
    <DataTable minWidth={760}>
      <THead>
        <Tr className="hover:bg-transparent">
          <Th className={cn(firstCell, "w-[330px]")} scope="col">
            Item
          </Th>
          <Th className="w-[140px]" scope="col">
            Kind
          </Th>
          <Th className="w-[150px]" scope="col">
            Failed checks
          </Th>
          <Th className={lastCell} scope="col">
            Graded
          </Th>
        </Tr>
      </THead>
      <TBody>
        {rows.map((row) => (
          <Tr key={row.key}>
            <Td className={firstCell}>
              <Item
                detail={`${row.person}${row.repeat > 1 ? ` · repeat ${row.repeat}` : ""}`}
                href={row.href}
                title={row.title}
              />
            </Td>
            <Td className="text-subtle-foreground">{expectLabel(row.kind)}</Td>
            <Td
              className={
                row.failed > 0
                  ? "text-fail font-semibold"
                  : "text-muted-foreground"
              }
            >
              {row.failed > 0 ? `${row.failed} failed` : "None"}
            </Td>
            <Td className={lastCell}>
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

const emptyText: Record<FailureTab, string> = {
  all: "No check failed here.",
  "hard-counted": "No hard or counted check failed here.",
  items: "No item matches these filters.",
  memory: "No memory check failed here.",
  search: "No search check failed here.",
  slips: "No slip here.",
};

/**
 * The failed checks of one setup, by tab, with the person, kind, and check
 * filters. The tab and filters are in the address. The "Every item" tab lists
 * every item, so a reply that passed stays reachable.
 */
export function SetupFailures({
  counts,
  failures,
  items,
  kinds,
  people,
  setupPage,
  view,
}: {
  counts: Record<FailureTab, number>;
  failures: readonly FailureRow[];
  items: readonly ItemRow[];
  kinds: readonly string[];
  people: readonly string[];
  setupPage: string;
  view: FailuresView;
}) {
  const rows = view.tab === "items" ? items : failures;
  return (
    <Panel
      className="scroll-mt-6"
      flush
      id="failures"
      right={
        <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">
          <SegmentedLinks
            active={view.tab}
            items={failureTabs.map((tab) => ({
              count: counts[tab],
              href: failuresHref(setupPage, { ...view, tab }),
              key: tab,
              label: failureTabLabel[tab],
            }))}
            label="Kind of check"
          />
          <AutoSubmitForm
            action={setupPage}
            key={`${view.tab}|${view.person ?? ""}|${view.kind ?? ""}`}
            scroll={false}
          >
            <input name="tab" type="hidden" value={view.tab} />
            {view.check === undefined ? null : (
              <input name="check" type="hidden" value={view.check} />
            )}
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
                ...kinds.map((kind) => ({
                  label: expectLabel(kind),
                  value: kind,
                })),
              ]}
              value={view.kind ?? ""}
            />
          </AutoSubmitForm>
        </div>
      }
      tip={{ content: tip, label: "About this list" }}
      title="Failures"
    >
      {view.check === undefined ? null : (
        <p className="text-muted-foreground flex flex-wrap items-center gap-2 px-[22px] pb-3 text-[13px]">
          Only failures of{" "}
          <b className="text-foreground">{checkLabel(view.check)}</b>.
          <Link
            className="hover:text-ring underline underline-offset-2"
            href={failuresHref(setupPage, { ...view, check: undefined })}
            scroll={false}
          >
            Show every check
          </Link>
        </p>
      )}
      {rows.length === 0 ? (
        <p className="text-muted-foreground px-[22px] py-4 text-[13px]">
          {emptyText[view.tab]}
        </p>
      ) : null}
      {rows.length > 0 && view.tab === "items" ? (
        <ItemTable rows={items} />
      ) : null}
      {rows.length > 0 && view.tab !== "items" ? (
        <FailureTable rows={failures} />
      ) : null}
    </Panel>
  );
}
