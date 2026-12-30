import { Chip } from "@/components/chip";
import { Folded } from "@/components/folded";
import {
  DetailField,
  JudgeBody,
  MonoValue,
  TextValue,
} from "@/components/judge-detail";
import { SegmentedLinks } from "@/components/segmented";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { failureTypeLabel, formatTime } from "@/lib/reports/format.ts";
import {
  type CategoryId,
  type CategorySummary,
  categoryIds,
  type FailureRecord,
  type RetrievalDetail,
} from "@/lib/reports/types.ts";

export type FailureFilter = CategoryId | "all";

export function parseFailureFilter(value: string | undefined): FailureFilter {
  if (value === undefined || value === "all") {
    return "all";
  }
  if ((categoryIds as readonly string[]).includes(value)) {
    return value as CategoryId;
  }
  return "all";
}

export function FailuresList({
  categories,
  failures,
  filter,
  runId,
}: {
  categories: CategorySummary[];
  failures: FailureRecord[];
  filter: FailureFilter;
  runId: string;
}) {
  const counts: Record<string, number> = { all: failures.length };
  for (const category of categories) {
    counts[category.id] = failures.filter(
      (item) => item.category === category.id
    ).length;
  }
  const visible =
    filter === "all"
      ? failures
      : failures.filter((item) => item.category === filter);
  const chips = [
    { id: "all" as const, label: "All" },
    ...categories
      .filter((category) => (counts[category.id] ?? 0) > 0)
      .map((category) => ({ id: category.id, label: category.label })),
  ];

  if (failures.length === 0) {
    return <NoFailures />;
  }

  return (
    <>
      <SegmentedLinks
        active={filter}
        items={chips.map((chip) => ({
          count: counts[chip.id] ?? 0,
          href: filterHref(runId, chip.id),
          key: chip.id,
          label: chip.label,
        }))}
        label="Kind of test"
      />
      {visible.length === 0 ? (
        <NoFailuresInCategory />
      ) : (
        <ul>
          {visible.map((failure) => (
            <FailureRow failure={failure} key={failure.id} />
          ))}
        </ul>
      )}
    </>
  );
}

function filterHref(runId: string, filter: FailureFilter): string {
  if (filter === "all") {
    return `/runs/${runId}#failures`;
  }
  return `/runs/${runId}?category=${filter}#failures`;
}

function NoFailures() {
  return (
    <Empty className="border">
      <EmptyHeader>
        <EmptyTitle>No failures</EmptyTitle>
        <EmptyDescription>
          Every non-skipped eval in this run passed its checks.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

function NoFailuresInCategory() {
  return (
    <Empty className="border">
      <EmptyHeader>
        <EmptyTitle>No failures in this category</EmptyTitle>
        <EmptyDescription>
          Try All, or pick another category that still has failed tests.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

function FailureRow({ failure }: { failure: FailureRecord }) {
  return (
    <li className="border-line border-t py-1 first:border-t-0">
      <Folded
        contentClassName="gap-3 pt-2 pb-4 pl-6"
        summary={
          <>
            <span className="w-28 flex-none truncate">{failure.id}</span>
            <span className="w-28 flex-none">
              <Chip>{failureTypeLabel[failure.type] ?? failure.type}</Chip>
            </span>
            <span
              className="text-muted-foreground min-w-0 flex-1 truncate font-normal"
              title={failure.message}
            >
              {failure.message}
            </span>
            <span className="text-muted-foreground flex-none pr-2 font-normal tabular-nums">
              {formatTime(failure.time)}
            </span>
          </>
        }
        tall
      >
        <FailureBody failure={failure} />
        {failure.badges.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {failure.badges.map((badge) => (
              <Chip key={badge.label} tone={badge.passed ? "default" : "fail"}>
                {badge.label}
                {badge.score === undefined ? "" : ` · ${badge.score}`}{" "}
                {badge.severity}
              </Chip>
            ))}
          </div>
        ) : null}
      </Folded>
    </li>
  );
}

function FailureBody({ failure }: { failure: FailureRecord }) {
  if (failure.type === "timeout") {
    return <TimeoutBody message={failure.message} />;
  }
  if (failure.type === "wrong_hit" && failure.retrieval !== undefined) {
    return <WrongHitBody retrieval={failure.retrieval} />;
  }
  if (failure.judge !== undefined) {
    return <JudgeBody judge={failure.judge} />;
  }
  return <CallFailedBody message={failure.message} />;
}

function CallFailedBody({ message }: { message: string }) {
  return (
    <>
      <DetailField label="Error">
        <TextValue>{message}</TextValue>
      </DetailField>
      <DetailField label="Note">
        <TextValue>
          No assertions ran — the call never returned, so there is nothing for
          the judge to grade.
        </TextValue>
      </DetailField>
    </>
  );
}

function TimeoutBody({ message }: { message: string }) {
  return (
    <>
      <DetailField label="Error">
        <TextValue>{message}</TextValue>
      </DetailField>
      <DetailField label="Note">
        <TextValue>
          The chat model timed out before it returned an answer, so there is
          nothing for the judge to grade.
        </TextValue>
      </DetailField>
    </>
  );
}

function WrongHitBody({ retrieval }: { retrieval: RetrievalDetail }) {
  return (
    <>
      <DetailField label="Expected top hit (journal id)">
        <MonoValue>{retrieval.expected}</MonoValue>
      </DetailField>
      <DetailField label="Actual top hit (journal id)">
        <MonoValue>{retrieval.actual}</MonoValue>
      </DetailField>
    </>
  );
}
