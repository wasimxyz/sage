import {
  buildExport,
  exportFileName,
  exportJsonl,
  parseExportFormat,
  parseHoldout,
} from "@/lib/reports/training.ts";
import { readMarks } from "@/lib/reports/training-store.ts";
import {
  loadMarkReports,
  loadSystemPrompts,
  reportKey,
  trainingFolder,
} from "@/lib/training-data.ts";

export const dynamic = "force-dynamic";

/**
 * The training file, as a download. `format` is `chat` or `pairs`, `system=1`
 * adds the Chat prompt, `tools=1` keeps the tool calls and their results, and
 * `holdout=a,b` leaves out the marks of those people. The rows come from the
 * marks and the reports they point at, never from anywhere else.
 */
export async function GET(request: Request): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const options = {
    format: parseExportFormat(query.get("format")),
    holdout: parseHoldout(query.get("holdout")),
    system: query.get("system") === "1",
    tools: query.get("tools") === "1",
  };
  const marks = await readMarks(trainingFolder().dir);
  const reports = await loadMarkReports(marks);
  const prompts = options.system
    ? await loadSystemPrompts(reports)
    : new Map<string, string | undefined>();
  const result = buildExport({
    marks,
    options,
    reports: (sweepId, setupId) => reports.get(reportKey(sweepId, setupId)),
    systemPrompt: (report) =>
      prompts.get(reportKey(report.sweepId, report.setupId)),
  });
  if (result.rows.length === 0) {
    return new Response("There is nothing to export.", {
      headers: { "Content-Type": "text/plain; charset=utf-8" },
      status: 404,
    });
  }
  return new Response(exportJsonl(result.rows), {
    headers: {
      "Cache-Control": "no-store",
      "Content-Disposition": `attachment; filename="${exportFileName(new Date())}"`,
      "Content-Type": "application/x-ndjson; charset=utf-8",
    },
  });
}
