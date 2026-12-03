import {
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

import {
  defaultBlobPrefix,
  type LocalReport,
  type StoredReport,
} from "./upload.ts";

const trailingSlashesPattern = /\/+$/u;

/** A stored report, as `list` gives it. */
export interface ListedReport extends StoredReport {
  pathname: string;
}

/** One page of `list`. */
export interface ListPage {
  blobs: ListedReport[];
  cursor?: string;
  hasMore: boolean;
}

export interface DownloadOptions {
  /** The folder the reports go to. */
  dir: string;
  /** Reads one stored report. Throws when it can't. */
  fetchReport: (pathname: string) => Promise<Uint8Array>;
  /** Lists one page of stored reports, like `list` from `@vercel/blob`. */
  listPage: (options: { cursor?: string; prefix: string }) => Promise<ListPage>;
  log?: (line: string) => void;
  prefix?: string;
}

export interface DownloadCounts {
  downloaded: number;
  replaced: number;
  skipped: number;
}

/**
 * The local file name of a stored report. Anything that isn't a file right
 * under the prefix gets undefined, so a download never writes outside the
 * report folder.
 */
export function reportFileName(
  pathname: string,
  prefix = defaultBlobPrefix
): string | undefined {
  const folder = `${prefix.replace(trailingSlashesPattern, "")}/`;
  if (!pathname.startsWith(folder)) {
    return;
  }
  const name = pathname.slice(folder.length);
  if (
    name.length === 0 ||
    name.startsWith(".") ||
    name.includes("/") ||
    name.includes("\\")
  ) {
    return;
  }
  return name;
}

/**
 * What the download does with a stored report. A report that isn't here is
 * downloaded. A copy uploaded after the local file last changed replaces it.
 * Anything else is skipped, so a newer local report is never replaced.
 */
export function downloadAction(
  stored: StoredReport,
  local: LocalReport | undefined
): "download" | "replace" | "skip" {
  if (local === undefined) {
    return "download";
  }
  return stored.uploadedAt.getTime() > local.mtimeMs ? "replace" : "skip";
}

/**
 * Saves every stored report under the prefix to `dir`. Each saved file gets
 * its upload time as its change time, so a later upload or download skips it.
 */
export async function downloadReports(
  options: DownloadOptions
): Promise<DownloadCounts> {
  const prefix = (options.prefix ?? defaultBlobPrefix).replace(
    trailingSlashesPattern,
    ""
  );
  const log = options.log ?? console.log;
  const counts: DownloadCounts = { downloaded: 0, replaced: 0, skipped: 0 };
  mkdirSync(options.dir, { recursive: true });
  let cursor: string | undefined;
  do {
    // biome-ignore lint/performance/noAwaitInLoops: each list page needs the previous cursor.
    const page = await options.listPage({ cursor, prefix: `${prefix}/` });
    for (const stored of page.blobs) {
      const name = reportFileName(stored.pathname, prefix);
      if (name === undefined) {
        log(`skip ${stored.pathname} (not a report file)`);
        counts.skipped += 1;
        continue;
      }
      const path = join(options.dir, name);
      const action = downloadAction(stored, localReport(path));
      if (action === "skip") {
        log(`skip ${name}`);
        counts.skipped += 1;
        continue;
      }
      // biome-ignore lint/performance/noAwaitInLoops: one report at a time keeps the log in order and the downloads gentle.
      const body = await options.fetchReport(stored.pathname);
      saveReport(path, body, stored.uploadedAt);
      if (action === "replace") {
        log(`replaced ${name}`);
        counts.replaced += 1;
      } else {
        log(`downloaded ${name}`);
        counts.downloaded += 1;
      }
    }
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor !== undefined);
  return counts;
}

function localReport(path: string): LocalReport | undefined {
  try {
    return statSync(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return;
    }
    throw error;
  }
}

/**
 * Writes a hidden temporary file, then renames it, so a download cut short
 * never leaves half a report. The upload skips hidden files.
 */
function saveReport(path: string, body: Uint8Array, uploadedAt: Date): void {
  const temporary = join(dirname(path), `.${basename(path)}.download`);
  try {
    writeFileSync(temporary, body);
    utimesSync(temporary, uploadedAt, uploadedAt);
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}
