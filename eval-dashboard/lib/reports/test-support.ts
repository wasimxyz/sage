import assert from "node:assert/strict";

import { parseSetupReport, parseSweepSummary } from "./sweep-parse.ts";
import type { ParseOutcome, SetupReport, SweepSummary } from "./sweep-types.ts";

// Helpers for the tests: read the sample files of one sweep the way the loader
// does, as a summary and a map of setup reports by setup id.

export interface ParsedSweep {
  reports: Map<string, ParseOutcome<SetupReport>>;
  summary: SweepSummary;
}

export function parsedSweep(
  files: Record<string, string>,
  sweepId: string
): ParsedSweep {
  const reports = new Map<string, ParseOutcome<SetupReport>>();
  let summary: SweepSummary | undefined;
  for (const [name, text] of Object.entries(files)) {
    if (name === `${sweepId}.sweep.json`) {
      const outcome = parseSweepSummary(text);
      assert.equal(outcome.kind, "ok", name);
      if (outcome.kind === "ok") {
        summary = outcome.value;
      }
    } else if (
      name.startsWith(`${sweepId}__`) &&
      name.endsWith(".report.json")
    ) {
      const outcome = parseSetupReport(text);
      assert.equal(outcome.kind, "ok", name);
      if (outcome.kind === "ok") {
        reports.set(outcome.value.setupId, outcome);
      }
    }
  }
  if (summary === undefined) {
    throw new Error(`The sample files have no summary for ${sweepId}.`);
  }
  return { reports, summary };
}

export function reportOf(parsed: ParsedSweep, setupId: string): SetupReport {
  const outcome = parsed.reports.get(setupId);
  if (outcome?.kind !== "ok") {
    throw new Error(`No sample report for ${setupId}.`);
  }
  return outcome.value;
}
