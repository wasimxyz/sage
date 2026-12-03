import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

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

/** The copy already in Blob, from `head`. */
export interface StoredReport {
  uploadedAt: Date;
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
