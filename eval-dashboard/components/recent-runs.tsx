import Link from "next/link";
import { PassRateBadge } from "@/components/pass-rate";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatClockTime, passRate } from "@/lib/reports/format.ts";
import { groupRunsByDate } from "@/lib/reports/matrix.ts";
import type { RunSummary } from "@/lib/reports/types.ts";

export function RecentRuns({ runs }: { runs: RunSummary[] }) {
  const groups = groupRunsByDate(runs);
  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-sm font-semibold">Recent runs</h3>
      {groups.map((group) => (
        <div className="flex flex-col gap-2" key={group.key}>
          <h4 className="text-muted-foreground text-[13px]">{group.label}</h4>
          <div className="overflow-x-auto">
            <Table className="w-full caption-bottom text-sm">
              <TableHeader>
                <TableRow className="border-b">
                  <TableHead className="text-muted-foreground h-10 px-2 text-left font-medium">
                    Started
                  </TableHead>
                  <TableHead className="text-muted-foreground h-10 px-2 text-left font-medium">
                    Dream
                  </TableHead>
                  <TableHead className="text-muted-foreground h-10 px-2 text-left font-medium">
                    Chat
                  </TableHead>
                  <TableHead className="text-muted-foreground h-10 px-2 text-left font-medium">
                    Embedding
                  </TableHead>
                  <TableHead className="text-muted-foreground h-10 px-2 text-left font-medium">
                    Tests
                  </TableHead>
                  <TableHead className="text-muted-foreground h-10 px-2 text-left font-medium">
                    Pass rate
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {group.runs.map((run) => (
                  <RunRow key={run.id} run={run} />
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      ))}
    </section>
  );
}

function RunRow({ run }: { run: RunSummary }) {
  const rate = passRate(run.passed, run.total);
  return (
    <TableRow className="hover:bg-muted/50 relative border-b">
      <TableCell className="p-2">
        <Link className="after:absolute after:inset-0" href={`/runs/${run.id}`}>
          {formatClockTime(run.startedAt)}
        </Link>
      </TableCell>
      <TableCell className="p-2 font-mono">{run.dreamModel}</TableCell>
      <TableCell className="p-2 font-mono">{run.chatModel}</TableCell>
      <TableCell className="p-2 font-mono">{run.embedModel}</TableCell>
      <TableCell className="p-2">{run.total}</TableCell>
      <TableCell className="p-2">
        <PassRateBadge rate={rate} />
      </TableCell>
    </TableRow>
  );
}
