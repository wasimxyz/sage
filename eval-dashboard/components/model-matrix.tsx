import Link from "next/link";
import { PassRate } from "@/components/pass-rate";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { passRate } from "@/lib/reports/format.ts";
import { dreamChatKey } from "@/lib/reports/matrix.ts";
import type { RunSummary } from "@/lib/reports/types.ts";

export function ModelMatrix({
  chatModels,
  dreamModels,
  lookup,
}: {
  chatModels: string[];
  dreamModels: string[];
  lookup: Map<string, RunSummary>;
}) {
  if (chatModels.length === 0 || dreamModels.length === 0) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyTitle>No runs for this embedding</EmptyTitle>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="overflow-x-auto">
      <Table className="w-auto border-separate border-spacing-2">
        <TableHeader>
          <TableRow className="border-0 hover:bg-transparent">
            <TableHead className="text-muted-foreground px-2 pb-2 text-left text-xs font-medium">
              <span className="block">dream ↓</span>
              <span>chat →</span>
            </TableHead>
            {chatModels.map((chat) => (
              <TableHead
                className="text-muted-foreground px-2 text-center font-mono text-xs font-medium"
                key={chat}
              >
                {chat}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {dreamModels.map((dream) => (
            <TableRow className="border-0 hover:bg-transparent" key={dream}>
              <TableHead className="pr-2 text-right font-mono text-xs font-medium">
                {dream}
              </TableHead>
              {chatModels.map((chat) => {
                const run = lookup.get(dreamChatKey(dream, chat));
                if (run === undefined) {
                  return (
                    <TableCell key={chat}>
                      <EmptyCell />
                    </TableCell>
                  );
                }
                return (
                  <TableCell key={chat}>
                    <MatrixCell run={run} />
                  </TableCell>
                );
              })}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function MatrixCell({ run }: { run: RunSummary }) {
  const rate = passRate(run.passed, run.total);
  return (
    <Button
      className="h-16 w-28 flex-col gap-0"
      nativeButton={false}
      render={<Link href={`/runs/${run.id}`} />}
      variant="outline"
    >
      <PassRate className="text-lg" rate={rate} />
      <span className="text-muted-foreground text-[11px]">
        {run.passed}/{run.total}
      </span>
    </Button>
  );
}

function EmptyCell() {
  return (
    <div className="text-muted-foreground flex h-16 w-28 items-center justify-center rounded-lg border border-dashed text-xs">
      —
    </div>
  );
}
