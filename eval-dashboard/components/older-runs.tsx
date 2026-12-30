import { EmbedFilter } from "@/components/embed-filter";
import { ModelMatrix } from "@/components/model-matrix";
import { Panel } from "@/components/panel";
import { RecentRuns } from "@/components/recent-runs";
import { passRate } from "@/lib/reports/format.ts";
import {
  filterByEmbed,
  latestByDreamChat,
  resolveEmbedModel,
  uniqueInOrder,
} from "@/lib/reports/matrix.ts";
import type { RunSummary } from "@/lib/reports/types.ts";

function summaryLine(runs: readonly RunSummary[]): string {
  const total = runs.reduce((sum, run) => sum + run.total, 0);
  const passed = runs.reduce((sum, run) => sum + run.passed, 0);
  const failed = runs.reduce((sum, run) => sum + run.failed, 0);
  return `${runs.length} ${runs.length === 1 ? "run" : "runs"} · ${total} ${total === 1 ? "test" : "tests"} · ${passRate(passed, total)}% overall pass rate · ${failed} failed ${failed === 1 ? "test" : "tests"}`;
}

/** The old JUnit runs from before sweeps: the model matrix, the embedding filter, and the recent runs. Each run still opens. */
export function OlderRuns({
  embed,
  runs,
}: {
  embed?: string;
  runs: RunSummary[];
}) {
  const embedModel = resolveEmbedModel(runs, embed);
  const embedOptions = uniqueInOrder(runs.map((run) => run.embedModel));
  const visible = filterByEmbed(runs, embedModel);
  const lookup = latestByDreamChat(visible);
  const dreamModels = uniqueInOrder(visible.map((run) => run.dreamModel));
  const chatModels = uniqueInOrder(visible.map((run) => run.chatModel));
  return (
    <Panel title="Older runs">
      <p className="text-muted-foreground">{summaryLine(runs)}</p>
      <div className="flex flex-col gap-6">
        <section className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-sm font-semibold">Results by model</h3>
            {embedOptions.length > 0 ? (
              <EmbedFilter options={embedOptions} value={embedModel} />
            ) : null}
          </div>
          <ModelMatrix
            chatModels={chatModels}
            dreamModels={dreamModels}
            lookup={lookup}
          />
        </section>
        <RecentRuns runs={runs} />
      </div>
    </Panel>
  );
}
