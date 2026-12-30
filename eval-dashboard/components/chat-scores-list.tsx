import { Chip } from "@/components/chip";
import { Folded } from "@/components/folded";
import { JudgeBody } from "@/components/judge-detail";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { formatTime } from "@/lib/reports/format.ts";
import type { ChatScore } from "@/lib/reports/types.ts";

export function ChatScoresList({ scores }: { scores: ChatScore[] }) {
  if (scores.length === 0) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyTitle>No Chat rows</EmptyTitle>
          <EmptyDescription>
            This run had no Chat evals, or Chat generation was skipped.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <ul>
      {scores.map((score) => (
        <ChatScoreRow key={score.id} score={score} />
      ))}
    </ul>
  );
}

function ChatScoreRow({ score }: { score: ChatScore }) {
  const judgeScore = score.judge?.score;
  return (
    <li className="border-line border-t py-1 first:border-t-0">
      <Folded
        contentClassName="gap-3 pt-2 pb-4 pl-6"
        summary={
          <>
            <span className="w-28 flex-none truncate">{score.id}</span>
            <span className="w-20 flex-none">
              <Chip tone={score.failed ? "fail" : "default"}>
                {score.failed ? "Failed" : "Passed"}
              </Chip>
            </span>
            <span className="text-muted-foreground min-w-0 flex-1 truncate font-normal">
              {judgeScore === undefined
                ? "No judge score"
                : `Factuality ${judgeScore}`}
            </span>
            <span className="text-muted-foreground flex-none pr-2 font-normal tabular-nums">
              {formatTime(score.time)}
            </span>
          </>
        }
        tall
      >
        {score.judge === undefined ? (
          <p className="text-muted-foreground">
            {score.message.length > 0
              ? score.message
              : "No judge score was recorded for this turn."}
          </p>
        ) : (
          <JudgeBody judge={score.judge} />
        )}
      </Folded>
    </li>
  );
}
