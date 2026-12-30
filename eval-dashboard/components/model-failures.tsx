import { CheckIcon } from "lucide-react";
import Link from "next/link";

import { Cell, cellTitle, levelClass } from "@/components/heat-map";
import { HoverTip } from "@/components/hover-tip";
import { Panel } from "@/components/panel";
import { loadSweep } from "@/lib/load-reports";
import { formatDay } from "@/lib/reports/format.ts";
import type { ListedSweep } from "@/lib/reports/must-pass.ts";
import {
  latestDefaultSweeps,
  modelFailures,
} from "@/lib/reports/overview-view.ts";
import { failuresHref, tabOfCheck } from "@/lib/reports/setup-view.ts";
import { setupHref } from "@/lib/reports/sweep-view.ts";
import { cn } from "@/lib/utils";

const legendSteps = [1, 2, 3, 4] as const;

const headClass =
  "text-muted-foreground flex items-end p-0 text-sm font-normal";

function Legend() {
  return (
    <span className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1">
      <span className="flex items-center gap-2">
        <span
          aria-hidden="true"
          className="bg-pass-soft text-pass flex h-4 w-6 items-center justify-center rounded-sm"
        >
          <CheckIcon className="size-3" />
        </span>
        Never fails
      </span>
      <span className="flex items-center gap-2">
        <span>% of items failed</span>
        <span>1</span>
        <span aria-hidden="true" className="flex gap-1">
          {legendSteps.map((step) => (
            <span
              className={cn("h-2 w-4 rounded-sm", levelClass[step])}
              key={step}
            />
          ))}
        </span>
        <span>30+</span>
      </span>
    </span>
  );
}

/** A green cell with a tick: the model was graded and never failed. */
function PassCell({ title }: { title: string }) {
  return (
    <span
      className="bg-pass-soft text-pass flex h-full min-h-7 items-center justify-center rounded-sm"
      title={title}
    >
      <CheckIcon aria-hidden="true" className="size-4" />
      <span className="sr-only">Never fails</span>
    </span>
  );
}

/** The checks no model failed, in one cell. A tick needs a grade on every one of them. */
function OthersCell({
  names,
  notGraded,
}: {
  names: readonly string[];
  notGraded: readonly string[];
}) {
  if (notGraded.length === 0) {
    return <PassCell title={`Never fails: ${names.join(", ")}`} />;
  }
  const passed = names.length - notGraded.length;
  return (
    <span
      className="text-muted-foreground flex h-full min-h-7 items-center justify-center rounded-sm text-sm tabular-nums"
      title={`Not graded: ${notGraded.join(", ")}`}
    >
      {passed === 0 ? "—" : `${passed} of ${names.length}`}
    </span>
  );
}

function OthersHead({ names }: { names: readonly string[] }) {
  return (
    <HoverTip content={names.join(", ")}>
      <button className="cursor-help text-left" type="button">
        {names.length} other {names.length === 1 ? "check" : "checks"}
      </button>
    </HoverTip>
  );
}

/**
 * Each chat model against the counted checks: a green tick where it never
 * failed, and otherwise the share of items that failed, darker for more.
 */
export async function ModelFailuresPanel({
  sweeps,
}: {
  sweeps: readonly ListedSweep[];
}) {
  const loaded = await Promise.all(
    latestDefaultSweeps(sweeps).map((item) => loadSweep(item.id))
  );
  const { columns, neverFailed, rows } = modelFailures(
    loaded.filter((sweep) => sweep !== null)
  );
  const count = columns.length + (neverFailed.length > 0 ? 1 : 0);
  if (count === 0) {
    return null;
  }
  return (
    <Panel
      right={<Legend />}
      tip={{
        content:
          "Each model's best setup in its latest Default sweep, on the counted checks. Must-pass checks are not here.",
        label: "About where each model passes and fails",
      }}
      title="Where each model passes and fails"
    >
      <div className="relative overflow-x-auto">
        <table
          className="grid gap-1 text-left"
          style={{
            gridTemplateColumns: `max-content repeat(${count}, minmax(88px, 120px))`,
          }}
        >
          <thead className="contents">
            <tr className="contents">
              <th className={headClass} scope="col">
                Model
              </th>
              {columns.map((column) => (
                <th className={headClass} key={column.id} scope="col">
                  {column.label}
                </th>
              ))}
              {neverFailed.length === 0 ? null : (
                <th className={headClass} scope="col">
                  <OthersHead names={neverFailed} />
                </th>
              )}
            </tr>
          </thead>
          <tbody className="contents">
            {rows.map((row) => {
              const page = setupHref(row.sweepId, row.setupId);
              return (
                <tr className="contents" key={row.model}>
                  <th
                    className="flex min-h-7 items-center p-0 pr-4 text-sm font-semibold"
                    scope="row"
                  >
                    <Link
                      className="whitespace-nowrap"
                      href={page}
                      title={
                        row.date === undefined
                          ? undefined
                          : `Default sweep, ${formatDay(row.date)}`
                      }
                    >
                      {row.model}
                    </Link>
                  </th>
                  {columns.map((column, index) => {
                    const cell = row.cells[index];
                    return cell === undefined ? null : (
                      <td className="p-0" key={column.id}>
                        {cell.rate === 0 ? (
                          <PassCell title={cellTitle(column.label, cell)} />
                        ) : (
                          <Cell
                            cell={cell}
                            href={failuresHref(page, {
                              check: column.id,
                              tab: tabOfCheck(column.id),
                            })}
                            title={cellTitle(column.label, cell)}
                            unit=""
                          />
                        )}
                      </td>
                    );
                  })}
                  {neverFailed.length === 0 ? null : (
                    <td className="p-0">
                      <OthersCell
                        names={neverFailed}
                        notGraded={row.notGraded}
                      />
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}
