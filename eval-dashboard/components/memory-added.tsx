import { Folded } from "@/components/folded";
import { type MemoryAddedView, recalledKind } from "@/lib/reports/item-view.ts";
import { excerptOf } from "@/lib/reports/reader-view.ts";
import type { RecalledRecordView } from "@/lib/reports/sweep-types.ts";

/** One record: closed it shows the start, open it shows all of it. */
function RecordRow({ record }: { record: RecalledRecordView }) {
  return (
    <Folded
      contentClassName="gap-2 pt-1 pb-2 pl-6"
      summary={
        <>
          <span className="flex-none">{recalledKind(record.id)}</span>
          {record.content.length === 0 ? null : (
            <span className="text-muted-foreground min-w-0 truncate font-normal">
              {excerptOf(record.content)}
            </span>
          )}
        </>
      }
    >
      <p className="text-muted-foreground font-mono text-sm break-all">
        {record.id}
      </p>
      <p className="whitespace-pre-wrap">{record.content}</p>
    </Folded>
  );
}

/** What Sage's memory added to Chat's context before one reply, above what Sage did. */
export function MemoryAdded({ memory }: { memory: MemoryAddedView }) {
  let empty = "";
  if (memory.records.length === 0) {
    empty = memory.failed
      ? "Recall failed, so memory added nothing."
      : "Memory added nothing before this reply.";
  }
  return (
    <section className="flex flex-col gap-3">
      <h3 className="font-semibold">Memory added</h3>
      <div className="border-line rounded-sm border p-4">
        {empty.length > 0 ? (
          <p className="text-muted-foreground">{empty}</p>
        ) : (
          <ul>
            {memory.records.map((record) => (
              <li key={record.id}>
                <RecordRow record={record} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
