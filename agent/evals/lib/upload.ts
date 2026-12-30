import { readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";

const trailingSlashesPattern = /\/+$/u;

export const defaultBlobPrefix = "sage-evals";

export function listReportFiles(dir: string): string[] {
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch (error) {
    if (isMissing(error)) {
      return [];
    }
    throw error;
  }
  const files: string[] = [];
  for (const name of names.sort()) {
    if (name.startsWith(".")) {
      continue;
    }
    const path = join(dir, name);
    if (!statSync(path).isFile()) {
      continue;
    }
    files.push(path);
  }
  return files;
}

export function blobPathname(
  filePath: string,
  prefix = defaultBlobPrefix
): string {
  const slash = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  const fileName = slash === -1 ? filePath : filePath.slice(slash + 1);
  const folder = prefix.replace(trailingSlashesPattern, "");
  return `${folder}/${fileName}`;
}

/** When a report file last changed, from `statSync`. */
export interface LocalReport {
  mtimeMs: number;
}

/** The copy already in Blob. */
export interface StoredReport {
  uploadedAt: Date;
}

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

/** Lists one page of stored reports, like `list` from `@vercel/blob`. */
export type ListReports = (options: {
  cursor?: string;
  prefix: string;
}) => Promise<ListPage>;

/** A report the upload sends. */
export interface PlannedUpload {
  action: "replace" | "upload";
  filePath: string;
  pathname: string;
}

export interface UploadOptions {
  /** Asks the question and says whether the answer was yes. */
  confirm: (question: string) => Promise<boolean>;
  /** The folder the reports are in. */
  dir: string;
  listPage: ListReports;
  log?: (line: string) => void;
  prefix?: string;
  /** Sends one report. Throws when it can't. */
  putReport: (report: PlannedUpload) => Promise<void>;
}

/**
 * What the upload does with a report file. A new name is uploaded. A file
 * that changed after its upload replaces the stored copy, because a resumed
 * sweep writes its reports again under the same names. Anything else is
 * skipped, so an older copy of a report never replaces a newer one.
 */
export function uploadAction(
  local: LocalReport,
  stored: StoredReport | undefined
): "replace" | "skip" | "upload" {
  if (stored === undefined) {
    return "upload";
  }
  return local.mtimeMs > stored.uploadedAt.getTime() ? "replace" : "skip";
}

/**
 * The files that are new or changed since their upload. It compares every file
 * with one list of what is stored, instead of asking about each file.
 */
async function planUpload(
  files: readonly string[],
  listPage: ListReports,
  prefix = defaultBlobPrefix
): Promise<PlannedUpload[]> {
  const stored = await listStoredReports(listPage, prefix);
  const planned: PlannedUpload[] = [];
  for (const filePath of files) {
    const pathname = blobPathname(filePath, prefix);
    const action = uploadAction(statSync(filePath), stored.get(pathname));
    if (action !== "skip") {
      planned.push({ action, filePath, pathname });
    }
  }
  return planned;
}

/** Every stored report under the prefix, by its pathname. */
async function listStoredReports(
  listPage: ListReports,
  prefix: string
): Promise<Map<string, StoredReport>> {
  const folder = `${prefix.replace(trailingSlashesPattern, "")}/`;
  const stored = new Map<string, StoredReport>();
  let cursor: string | undefined;
  do {
    // biome-ignore lint/performance/noAwaitInLoops: each list page needs the previous cursor.
    const page = await listPage({ cursor, prefix: folder });
    for (const report of page.blobs) {
      stored.set(report.pathname, report);
    }
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor !== undefined);
  return stored;
}

/**
 * Shows the reports that are new or changed, asks, then sends them. With
 * nothing to send, it says so and doesn't ask.
 */
export async function uploadReports(options: UploadOptions): Promise<void> {
  const { dir, listPage, prefix } = options;
  const log = options.log ?? console.log;
  const files = listReportFiles(dir);
  if (files.length === 0) {
    log("No eval reports to upload.");
    return;
  }

  const shown = await planUpload(files, listPage, prefix);
  if (shown.length === 0) {
    log(`Nothing to upload. Vercel Blob has all ${files.length} eval reports.`);
    return;
  }
  log(`Eval reports to upload from ${dir}:`);
  for (const { action, filePath } of shown) {
    log(
      `  ${action === "upload" ? "new    " : "changed"}  ${basename(filePath)}`
    );
  }
  const added = shown.filter(({ action }) => action === "upload").length;
  log(
    `${added} new, ${shown.length - added} changed, ${files.length - shown.length} already uploaded.`
  );
  if (!(await options.confirm("Upload them to Vercel Blob? [y/N] "))) {
    log("Skipping upload.");
    return;
  }

  // The question can wait for hours after a long run, and another run may
  // upload some of these reports meanwhile. So compare them again, and send
  // only what still needs it.
  const planned = await planUpload(
    shown.map(({ filePath }) => filePath),
    listPage,
    prefix
  );
  let uploaded = 0;
  let replaced = 0;
  for (const report of planned) {
    // biome-ignore lint/performance/noAwaitInLoops: one report at a time keeps the log in order and the uploads gentle.
    await options.putReport(report);
    if (report.action === "replace") {
      log(`replaced ${report.pathname}`);
      replaced += 1;
    } else {
      log(`uploaded ${report.pathname}`);
      uploaded += 1;
    }
  }
  log(
    `Done. uploaded=${uploaded} replaced=${replaced} skipped=${files.length - planned.length}`
  );
}

/**
 * The variables the upload and the download read from the env files: the Blob
 * settings and the report folder. The gateway key in .env.local stays out.
 */
export function isBlobVariable(name: string): boolean {
  return (
    name.startsWith("BLOB_") ||
    name.startsWith("SAGE_EVAL_") ||
    name === "VERCEL_OIDC_TOKEN"
  );
}

/** Throws unless `env` holds a Blob token, or a store id with an OIDC token. */
export function requireBlobCredentials(
  env: Record<string, string | undefined>
): void {
  const token = env.BLOB_READ_WRITE_TOKEN;
  const storeId = env.BLOB_STORE_ID;
  const oidc = env.VERCEL_OIDC_TOKEN;
  if (
    (token !== undefined && token.length > 0) ||
    (storeId !== undefined &&
      storeId.length > 0 &&
      oidc !== undefined &&
      oidc.length > 0)
  ) {
    return;
  }
  throw new Error(
    "Set BLOB_READ_WRITE_TOKEN, or BLOB_STORE_ID and VERCEL_OIDC_TOKEN from a connected Vercel Blob store."
  );
}

export function contentTypeFor(filePath: string): string {
  if (filePath.endsWith(".xml")) {
    return "application/xml";
  }
  if (filePath.endsWith(".json")) {
    return "application/json";
  }
  if (filePath.endsWith(".log")) {
    return "text/plain; charset=utf-8";
  }
  return "application/octet-stream";
}

function isMissing(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === "object" &&
    "code" in error &&
    (error as { code: string }).code === "ENOENT"
  );
}
