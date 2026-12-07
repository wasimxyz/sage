import { ChevronRightIcon } from "lucide-react";
import { InfoTip } from "@/components/info-tip";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { type MemoryAddedView, recalledKind } from "@/lib/reports/item-view.ts";
import { excerptOf } from "@/lib/reports/reader-view.ts";
import type { RecalledRecordView } from "@/lib/reports/sweep-types.ts";

const tip =
  "With memory on, Sage's memory adds topic pages, About you, and the entries and chats close to the message to Chat's context before the reply. Open a record to read all of it.";

/** One record: closed it shows the start, open it shows all of it. */
function RecordRow({ record }: { record: RecalledRecordView }) {
  return (
    <Collapsible className="group">
      <CollapsibleTrigger className="w-full text-left [&::-webkit-details-marker]:hidden">
        <span className="flex items-center gap-1 font-semibold">
          <ChevronRightIcon
            aria-hidden="true"
            className="text-faint size-3.5 flex-none transition-transform group-data-[open]:rotate-90"
          />
          {recalledKind(record.id)}
          <span className="text-faint ml-1 font-mono text-[12px] font-normal">
            {record.id}
          </span>
        </span>
        {record.content.length === 0 ? null : (
          <span className="text-muted-foreground mt-0.5 block pl-[18px] group-data-[open]:hidden">
            {excerptOf(record.content)}
          </span>
        )}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <p className="text-subtle-foreground mt-1 pl-[18px] whitespace-pre-wrap">
          {record.content}
        </p>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** What Sage's memory added before one reply, above what Sage did. */
export function MemoryAdded({ memory }: { memory: MemoryAddedView }) {
  let empty = "";
  if (memory.records.length === 0) {
    empty = memory.failed
      ? "Recall failed, so memory added nothing."
      : "Memory added nothing before this reply.";
  }
  return (
    <div className="border-line rounded-[10px] border">
      <div className="border-line text-foreground flex items-center border-b px-3.5 py-2.5 text-xs font-semibold">
        Memory added
        <InfoTip label="About what memory added">{tip}</InfoTip>
      </div>
      <div className="px-3.5 py-3 text-[13px]">
        {empty.length > 0 ? (
          <p className="text-muted-foreground">{empty}</p>
        ) : (
          <ul className="flex flex-col gap-2.5">
            {memory.records.map((record) => (
              <li key={record.id}>
                <RecordRow record={record} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
