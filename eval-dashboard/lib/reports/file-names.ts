import { runIdFromPathname } from "./run-id.ts";

export const setupReportSuffix = ".report.json";
export const sweepSummarySuffix = ".sweep.json";
export const detailsSuffix = ".details.json";
export const calibrationReportSuffix = ".calibration.json";

const idSeparator = "__";
const setupIdPattern = /^[0-9a-f]{10}$/u;
const personPattern = /^[a-z0-9][a-z0-9-]*$/u;

export type ReportFile =
  | { kind: "calibration"; runId: string }
  | { kind: "details"; person: string; setupId: string; sweepId: string }
  | { kind: "run"; id: string }
  | { kind: "setup"; setupId: string; sweepId: string }
  | { kind: "sweep"; sweepId: string };

/**
 * Sorts a report file by its suffix. This runs before parseRunId, which throws
 * on the new names. A legacy run has up to three files with the same run id.
 */
export function classifyReportFile(pathname: string): ReportFile | undefined {
  const fileName = baseName(pathname);
  if (fileName.endsWith(calibrationReportSuffix)) {
    const runId = fileName.slice(0, -calibrationReportSuffix.length);
    return runId.length === 0 ? undefined : { kind: "calibration", runId };
  }
  if (fileName.endsWith(detailsSuffix)) {
    return detailsFile(fileName.slice(0, -detailsSuffix.length));
  }
  if (fileName.endsWith(setupReportSuffix)) {
    return setupFile(fileName.slice(0, -setupReportSuffix.length));
  }
  if (fileName.endsWith(sweepSummarySuffix)) {
    const sweepId = fileName.slice(0, -sweepSummarySuffix.length);
    return sweepId.length === 0 ? undefined : { kind: "sweep", sweepId };
  }
  const id = runIdFromPathname(fileName);
  return id === undefined ? undefined : { id, kind: "run" };
}

/** `<sweepId>__<setupId>`. The setup id is the last 10 hex characters. */
function setupFile(stem: string): ReportFile | undefined {
  const cut = stem.lastIndexOf(idSeparator);
  if (cut <= 0) {
    return;
  }
  const sweepId = stem.slice(0, cut);
  const setupId = stem.slice(cut + idSeparator.length);
  if (!setupIdPattern.test(setupId)) {
    return;
  }
  return { kind: "setup", setupId, sweepId };
}

/**
 * `<sweepId>__<setupId>__<person>`. The person is the text after the last
 * separator, and the setup id is the text between the last two separators. A
 * sweep id can hold a separator too, so the split is always on the last two.
 */
function detailsFile(stem: string): ReportFile | undefined {
  const cut = stem.lastIndexOf(idSeparator);
  if (cut <= 0) {
    return;
  }
  const person = stem.slice(cut + idSeparator.length);
  if (!personPattern.test(person)) {
    return;
  }
  const setup = setupFile(stem.slice(0, cut));
  if (setup?.kind !== "setup") {
    return;
  }
  return {
    kind: "details",
    person,
    setupId: setup.setupId,
    sweepId: setup.sweepId,
  };
}

/** The key of one setup's details for one person in a sweep's file index. */
export function detailsKey(setupId: string, person: string): string {
  return `${setupId}${idSeparator}${person}`;
}

function baseName(pathname: string): string {
  const slash = Math.max(pathname.lastIndexOf("/"), pathname.lastIndexOf("\\"));
  return slash === -1 ? pathname : pathname.slice(slash + 1);
}
