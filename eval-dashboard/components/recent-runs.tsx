import Link from "next/link";
import {
  DataTable,
  numberCell,
  TBody,
  Td,
  THead,
  Th,
  Tr,
} from "@/components/data-table";
import { PassRate } from "@/components/pass-rate";
import { formatClockTime } from "@/lib/reports/format.ts";
import { groupRunsByDate } from "@/lib/reports/matrix.ts";
import type { RunSummary } from "@/lib/reports/types.ts";

export function RecentRuns({ runs }: { runs: RunSummary[] }) {
  const groups = groupRunsByDate(runs);
  return (
    <section className="flex flex-col gap-4">
      <h3 className="text-sm font-semibold">Recent runs</h3>
      {groups.map((group) => (
        <div className="flex flex-col gap-2" key={group.key}>
          <h4 className="text-muted-foreground text-sm">{group.label}</h4>
          <DataTable className="table-fixed" minWidth={720}>
            <THead>
              <Tr className="hover:bg-transparent">
                <Th scope="col">Started</Th>
                <Th scope="col">Dream</Th>
                <Th scope="col">Chat</Th>
                <Th scope="col">Embedding</Th>
                <Th className="text-right" scope="col">
                  Tests
                </Th>
                <Th scope="col">Pass rate</Th>
              </Tr>
            </THead>
            <TBody>
              {group.runs.map((run) => (
                <RunRow key={run.id} run={run} />
              ))}
            </TBody>
          </DataTable>
        </div>
      ))}
    </section>
  );
}

function RunRow({ run }: { run: RunSummary }) {
  return (
    <Tr className="relative">
      <Td>
        <Link className="after:absolute after:inset-0" href={`/runs/${run.id}`}>
          {formatClockTime(run.startedAt)}
        </Link>
      </Td>
      <Td className="font-mono">{run.dreamModel}</Td>
      <Td className="font-mono">{run.chatModel}</Td>
      <Td className="font-mono">{run.embedModel}</Td>
      <Td className={numberCell}>{run.total}</Td>
      <Td>
        <PassRate passed={run.passed} total={run.total} />
      </Td>
    </Tr>
  );
}
