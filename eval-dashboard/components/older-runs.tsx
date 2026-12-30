import { EmbedFilter } from "@/components/embed-filter";
import { ModelMatrix } from "@/components/model-matrix";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { RecentRuns } from "@/components/recent-runs";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { passRate } from "@/lib/reports/format.ts";
import {
  filterByEmbed,
  latestByDreamChat,
  resolveEmbedModel,
  uniqueInOrder,
} from "@/lib/reports/matrix.ts";
import type { RunSummary } from "@/lib/reports/types.ts";

/** How many runs and tests there are, and how many passed. */
function summaryFacts(runs: readonly RunSummary[]): string[] {
  const total = runs.reduce((sum, run) => sum + run.total, 0);
  const passed = runs.reduce((sum, run) => sum + run.passed, 0);
  const failed = runs.reduce((sum, run) => sum + run.failed, 0);
  return [
    `${runs.length} ${runs.length === 1 ? "run" : "runs"}`,
    `${total} ${total === 1 ? "test" : "tests"}`,
    `${passRate(passed, total)}% overall pass rate`,
    `${failed} failed ${failed === 1 ? "test" : "tests"}`,
  ];
}

/** The page of the old JUnit runs from before sweeps: the model matrix, the embedding filter, and the recent runs. Each run still opens. */
export function OlderRuns({
  embed,
  runs,
}: {
  embed?: string;
  runs: RunSummary[];
}) {
  if (runs.length === 0) {
    return (
      <>
        <PageHeader title="Older runs" />
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No older runs</EmptyTitle>
            <EmptyDescription>
              The runs from before sweeps show here.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </>
    );
  }
  const embedModel = resolveEmbedModel(runs, embed);
  const embedOptions = uniqueInOrder(runs.map((run) => run.embedModel));
  const visible = filterByEmbed(runs, embedModel);
  const lookup = latestByDreamChat(visible);
  const dreamModels = uniqueInOrder(visible.map((run) => run.dreamModel));
  const chatModels = uniqueInOrder(visible.map((run) => run.chatModel));
  return (
    <>
      <PageHeader facts={summaryFacts(runs)} title="Older runs" />
      <Panel
        right={
          embedOptions.length > 0 ? (
            <EmbedFilter options={embedOptions} value={embedModel} />
          ) : undefined
        }
        title="Results by model"
      >
        <ModelMatrix
          chatModels={chatModels}
          dreamModels={dreamModels}
          lookup={lookup}
        />
      </Panel>
      <RecentRuns runs={runs} />
    </>
  );
}
