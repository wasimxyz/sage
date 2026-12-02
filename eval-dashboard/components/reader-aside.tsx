import { GradeList } from "@/components/grade-list";
import { InfoTip } from "@/components/info-tip";
import { JudgeCallView } from "@/components/turn-details";
import { Card } from "@/components/ui/card";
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

const tabClass =
  "h-[46px] flex-none rounded-none border-0 text-[13px] font-semibold group-data-horizontal/tabs:after:bottom-0";

const panelClass = "flex flex-col gap-3.5 px-[18px] py-4";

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
    <div>
      <div className="text-faint flex items-center text-xs">
        {label}
        {tip === undefined ? null : (
          <InfoTip label={tip.label}>{tip.content}</InfoTip>
        )}
      </div>
      <div className="mt-0.5 font-semibold">{children}</div>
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
    <div className={cn(panelClass, "text-[13px]")}>
      {keyOf.kind === undefined ? null : (
        <Field label="Kind of message">{expectLabel(keyOf.kind)}</Field>
      )}
      {keyOf.replyKinds.length === 0 ? null : (
        <Field label="Kind of message, by exchange">
          <ul className="flex flex-col gap-0.5 font-normal">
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
        <div>
          <Field label="Search">{keyOf.search.label}</Field>
          <p className="text-faint mt-0.5 text-xs">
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
          <ul className="mt-1 flex flex-col gap-1.5 font-normal">
            {keyOf.needs.map((need, index) => (
              <li
                className="bg-row-hover flex flex-col gap-1 rounded-lg px-2.5 py-2"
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
                      need.found ? "text-pass" : "text-fail-strong"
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
      <p className={cn(panelClass, "text-muted-foreground text-[13px]")}>
        No details file was saved for this person, so the judge's calls are not
        here.
      </p>
    );
  }
  const groups = judgeGroups(details, item);
  if (groups.length === 0) {
    return (
      <p className={cn(panelClass, "text-muted-foreground text-[13px]")}>
        No judge call is recorded for this item.
      </p>
    );
  }
  return (
    <div className={panelClass}>
      {groups.map((group) => (
        <section className="flex flex-col gap-3.5" key={group.title}>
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
    <Card
      className="min-w-0 flex-[1_1_340px] gap-0 overflow-hidden py-0"
      role="complementary"
    >
      <Tabs className="gap-0" defaultValue="grades">
        <TabsList
          aria-label="Details"
          className="border-border h-[46px] w-full rounded-none border-b p-0"
          variant="line"
        >
          <TabsTrigger className={cn(tabClass, "flex-1")} value="grades">
            Grades
          </TabsTrigger>
          <TabsTrigger className={cn(tabClass, "flex-1")} value="key">
            Answer key
          </TabsTrigger>
          <TabsTrigger className={cn(tabClass, "flex-1")} value="judge">
            Judge
          </TabsTrigger>
        </TabsList>
        <TabsContent value="grades">
          <div className={panelClass}>
            {whole ? (
              <p className="text-muted-foreground text-[13px]">
                Checks and scores for the whole conversation. Each reply has its
                own beside it.
              </p>
            ) : null}
            <GradeList
              journalErrors={journalErrors}
              rows={rows}
              rubricTitle={whole ? "Conversation rubric, 1 to 5" : undefined}
            />
          </div>
        </TabsContent>
        <TabsContent value="key">
          <AnswerKeyPanel keyOf={answerKey(item)} />
        </TabsContent>
        <TabsContent value="judge">
          <JudgePanel details={details} item={item} />
        </TabsContent>
      </Tabs>
    </Card>
  );
}
