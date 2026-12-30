import Link from "next/link";
import { Chip } from "@/components/chip";
import {
  DataTable,
  numberCell,
  TBody,
  Td,
  THead,
  Th,
  Tr,
} from "@/components/data-table";
import { HoverTip } from "@/components/hover-tip";
import { Panel } from "@/components/panel";
import { RowBar } from "@/components/row-bar";
import {
  formatDate,
  formatDayTime,
  formatHours,
  formatPerItem,
  formatScore,
  formatUsd,
} from "@/lib/reports/format.ts";
import { type ListedSweep, unmeasuredText } from "@/lib/reports/must-pass.ts";
import {
  passedText,
  sweepHeadline,
  topSetupParts,
} from "@/lib/reports/overview-view.ts";
import { sweepHref, sweepListName } from "@/lib/reports/sweep-view.ts";

function whenOf(item: ListedSweep): string {
  if (item.startedAt !== undefined) {
    return formatDayTime(item.startedAt);
  }
  return item.date === undefined ? "Date unknown" : formatDate(item.date);
}

function SweepCell({ item }: { item: ListedSweep }) {
  return (
    <>
      <Link
        className="font-semibold underline-offset-4 after:absolute after:inset-0 hover:underline"
        href={sweepHref(item.id)}
      >
        {sweepListName(item)}
      </Link>
      <div className="text-muted-foreground text-xs">{whenOf(item)}</div>
    </>
  );
}

function SweepRow({ item }: { item: ListedSweep }) {
  const { outcome } = item;
  if (outcome.kind !== "ok") {
    return (
      <Tr className="relative">
        <Td>
          <SweepCell item={item} />
        </Td>
        <Td colSpan={7}>
          <Chip tone="fail">
            {outcome.kind === "unsupported"
              ? "Unsupported report"
              : "Could not read"}
          </Chip>{" "}
          <span className="text-muted-foreground">{outcome.message}</span>
        </Td>
      </Tr>
    );
  }
  const headline = sweepHeadline(outcome.value);
  const best = topSetupParts(item);
  return (
    <Tr className="relative">
      <Td>
        <SweepCell item={item} />
      </Td>
      <Td className={numberCell}>{headline.setups}</Td>
      <Td>
        {best === undefined ? (
          <span className="text-muted-foreground">No setups ranked</span>
        ) : (
          <>
            {best.name}
            {best.detail.length > 0 ? (
              <div className="text-muted-foreground text-xs">{best.detail}</div>
            ) : null}
          </>
        )}
      </Td>
      <Td>
        <div className="flex items-center gap-2">
          <span className="w-16 flex-none whitespace-nowrap tabular-nums">
            {passedText(headline, item.unmeasured)}
          </span>
          {item.unmeasured.length === 0 ? (
            <RowBar max={headline.setups} value={headline.passedHard} />
          ) : (
            <span className="text-muted-foreground text-xs">
              {unmeasuredText(item.unmeasured)}
            </span>
          )}
        </div>
      </Td>
      <Td className={numberCell}>
        {headline.bestCounted === null
          ? "—"
          : formatPerItem(headline.bestCounted)}
      </Td>
      <Td className={numberCell}>{formatScore(headline.bestRubric)}</Td>
      <Td className={numberCell}>{formatHours(headline.hours)}</Td>
      <Td className={numberCell}>
        {outcome.value.cloud === "claude" ? (
          <HoverTip content="At API prices">
            <span>{formatUsd(outcome.value.actual.costUsd)}</span>
          </HoverTip>
        ) : (
          formatUsd(outcome.value.actual.costUsd)
        )}
      </Td>
    </Tr>
  );
}

const tableTip =
  "Failures per item and the quality score are the best setup's own. A setup can rank first and still fail a must-pass check, and a sweep that sends no chat does not measure every one. Cost is what the judge and the simulated user cost. A sweep that ran on a Claude plan shows it at API prices, which you did not pay unless usage credits are on.";

/** Every sweep the filters leave, newest first, one row each. */
export function AllSweepsTable({
  items,
  total,
}: {
  items: readonly ListedSweep[];
  /** How many sweeps there are before the filters. */
  total: number;
}) {
  return (
    <Panel
      note={
        items.length === total
          ? undefined
          : `Showing ${items.length} of ${total}`
      }
      tip={{ content: tableTip, label: "About this table" }}
      title="All sweeps"
    >
      {items.length === 0 ? (
        <p className="text-muted-foreground">No sweep matches these filters.</p>
      ) : (
        <DataTable minWidth={960}>
          <THead>
            <Tr className="hover:bg-transparent">
              <Th scope="col">Sweep</Th>
              <Th className="text-right" scope="col">
                Setups
              </Th>
              <Th scope="col">Best setup</Th>
              <Th scope="col">Pass every must-pass check</Th>
              <Th className="text-right" scope="col">
                Failures per item
              </Th>
              <Th className="text-right" scope="col">
                Quality score
              </Th>
              <Th className="text-right" scope="col">
                Run time
              </Th>
              <Th className="text-right" scope="col">
                Cost
              </Th>
            </Tr>
          </THead>
          <TBody>
            {items.map((item) => (
              <SweepRow item={item} key={item.id} />
            ))}
          </TBody>
        </DataTable>
      )}
    </Panel>
  );
}
