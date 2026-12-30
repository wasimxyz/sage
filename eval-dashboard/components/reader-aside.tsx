import { GradeList } from "@/components/grade-list";
import { InfoTip } from "@/components/info-tip";
import { JudgeCallView } from "@/components/turn-details";
import { Card, CardContent } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { expectLabel } from "@/lib/reports/item-view.ts";
import {
  type AnswerKey,
  answerKey,
  asideRows,
  judgeGroups,
} from "@/lib/reports/reader-view.ts";
import type { ReportDetails, ReportItem } from "@/lib/reports/sweep-types.ts";
import { cn } from "@/lib/utils";

function Field({
  children,
  label,
  tip,
}: {
  children: React.ReactNode;
  label: string;
  tip?: { content: string; label: string };
}) {
  return (
    <div className="flex flex-col gap-1">
      <div className="text-muted-foreground flex items-center text-xs">
        {label}
        {tip === undefined ? null : (
          <InfoTip label={tip.label}>{tip.content}</InfoTip>
        )}
      </div>
      <div className="font-semibold">{children}</div>
    </div>
  );
}

function sentence(text: string): string {
  return text.length === 0
    ? text
    : `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/** What the reports hold about what the reply should do. A row is left out when no report has it. */
function AnswerKeyPanel({ keyOf }: { keyOf: AnswerKey }) {
  const manyNeeds = keyOf.needs.length > 1;
  return (
    <div className="flex flex-col gap-4">
      {keyOf.kind === undefined ? null : (
        <Field label="Kind of message">{expectLabel(keyOf.kind)}</Field>
      )}
      {keyOf.replyKinds.length === 0 ? null : (
        <Field label="Kind of message, by exchange">
          <ul className="flex flex-col gap-1 font-normal">
            {keyOf.replyKinds.map((entry) => (
              <li key={`${entry.exchange}-${entry.kind}`}>
                Exchange {entry.exchange}: {expectLabel(entry.kind)}
              </li>
            ))}
          </ul>
        </Field>
      )}
      <Field label="Journal">{sentence(keyOf.journal)}</Field>
      {keyOf.search === undefined ? null : (
        <div className="flex flex-col gap-1">
          <Field label="Search">{keyOf.search.label}</Field>
          <p className="text-muted-foreground text-xs">
            From the {keyOf.search.source} check.
          </p>
        </div>
      )}
      {keyOf.needs.length === 0 ? null : (
        <Field
          label="Needs"
          tip={{
            content:
              "The entries a good answer depends on. Each must show up in a search result, and be read in full when a snippet isn't enough.",
            label: "About needs",
          }}
        >
          <ul className="flex flex-col gap-2 font-normal">
            {keyOf.needs.map((need, index) => (
              <li
                className="bg-row-hover flex flex-col gap-1 rounded-lg px-3 py-2"
                // biome-ignore lint/suspicious/noArrayIndexKey: one need per time the check applied, and the list never reorders
                key={`${need.exchange ?? "item"}-${index}`}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="text-xs">
                    {manyNeeds && need.exchange !== null
                      ? `Exchange ${need.exchange}`
                      : "Found what it needed"}
                  </span>
                  <span
                    className={cn(
                      "text-xs font-semibold",
                      need.found ? "text-muted-foreground" : "text-foreground"
                    )}
                  >
                    {need.found ? "Found" : "Not found"}
                  </span>
                </span>
                {need.reason.length > 0 ? (
                  <span className="text-muted-foreground text-xs">
                    {need.reason}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </Field>
      )}
    </div>
  );
}

function JudgePanel({
  details,
  item,
}: {
  details: ReportDetails | undefined;
  item: ReportItem;
}) {
  if (details === undefined) {
    return (
      <p className="text-muted-foreground">
        No details file was saved for this person, so the judge's calls are not
        here.
      </p>
    );
  }
  const groups = judgeGroups(details, item);
  if (groups.length === 0) {
    return (
      <p className="text-muted-foreground">
        No judge call is recorded for this item.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {groups.map((group) => (
        <section className="flex flex-col gap-4" key={group.title}>
          {groups.length > 1 ? (
            <h3 className="text-muted-foreground text-xs font-semibold">
              {group.title}
            </h3>
          ) : null}
          {group.calls.map((call) => (
            <JudgeCallView
              call={call}
              key={call.callId}
              promptParts={details.promptParts}
            />
          ))}
        </section>
      ))}
    </div>
  );
}

/**
 * The tabs beside the reply. Grades holds the failed checks as cards and the
 * rubric scores. Answer key holds what the reports say the reply should do.
 * Judge holds each call the judge made about the item.
 */
export function ReaderAside({
  details,
  item,
}: {
  /** The person's details for this setup. Missing when the run has no details file. */
  details?: ReportDetails;
  item: ReportItem;
}) {
  const { journalErrors, rows, whole } = asideRows(item);
  return (
    <Card className="min-w-0" role="complementary">
      <CardContent>
        <Tabs className="gap-4" defaultValue="grades">
          <TabsList aria-label="Details" className="max-w-full self-start">
            <TabsTrigger value="grades">Grades</TabsTrigger>
            <TabsTrigger value="key">Answer key</TabsTrigger>
            <TabsTrigger value="judge">Judge</TabsTrigger>
          </TabsList>
          <TabsContent className="flex flex-col gap-4" value="grades">
            {whole ? (
              <p className="text-muted-foreground">
                Checks and scores for the whole conversation. Each reply has its
                own beside it.
              </p>
            ) : null}
            <GradeList
              journalErrors={journalErrors}
              rows={rows}
              rubricTitle={whole ? "Conversation rubric, 1 to 5" : undefined}
            />
          </TabsContent>
          <TabsContent value="key">
            <AnswerKeyPanel keyOf={answerKey(item)} />
          </TabsContent>
          <TabsContent value="judge">
            <JudgePanel details={details} item={item} />
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}
