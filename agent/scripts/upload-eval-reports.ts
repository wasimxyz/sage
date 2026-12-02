import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { BlobNotFoundError, head, put } from "@vercel/blob";

import {
  blobPathname,
  contentTypeFor,
  defaultBlobPrefix,
  listReportFiles,
  type StoredReport,
  uploadAction,
} from "../evals/lib/upload.ts";
import { loadEvalEnv } from "./eval/env.ts";

// A value already set in the shell keeps its value. The upload reads only the
// Blob settings and the report folder, so the gateway key in .env.local stays
// out of this process.
loadEvalEnv(
  fileURLToPath(new URL("..", import.meta.url)),
  process.env,
  isUploadVariable
);

function isUploadVariable(name: string): boolean {
  return (
    name.startsWith("BLOB_") ||
    name.startsWith("SAGE_EVAL_") ||
    name === "VERCEL_OIDC_TOKEN"
  );
}

const reportsDir =
  process.env.SAGE_EVAL_REPORTS ??
  join(fileURLToPath(new URL("../evals/reports", import.meta.url)));
const prefix = process.env.SAGE_EVAL_BLOB_PREFIX ?? defaultBlobPrefix;
const access: "private" | "public" =
  process.env.SAGE_EVAL_BLOB_ACCESS === "public" ? "public" : "private";

async function main(): Promise<void> {
  const files = listReportFiles(reportsDir);
  if (files.length === 0) {
    console.log("No eval reports to upload.");
    return;
  }

  requireCredentials();

  let uploaded = 0;
  let replaced = 0;
  let skipped = 0;
  for (const filePath of files) {
    const pathname = blobPathname(filePath, prefix);
    const action = uploadAction(
      statSync(filePath),
      // biome-ignore lint/performance/noAwaitInLoops: one report at a time keeps the log in order and the uploads gentle.
      await storedReport(pathname)
    );
    if (action === "skip") {
      console.log(`skip ${pathname}`);
      skipped += 1;
      continue;
    }
    const body = readFileSync(filePath);
    const result = await put(pathname, body, {
      access,
      addRandomSuffix: false,
      allowOverwrite: action === "replace",
      contentType: contentTypeFor(filePath),
      multipart: body.length > 4 * 1024 * 1024,
    });
    if (action === "replace") {
      console.log(`replaced ${result.pathname}`);
      replaced += 1;
    } else {
      console.log(`uploaded ${result.pathname}`);
      uploaded += 1;
    }
  }
  console.log(
    `Done. uploaded=${uploaded} replaced=${replaced} skipped=${skipped}`
  );
}

function requireCredentials(): void {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  const storeId = process.env.BLOB_STORE_ID;
  const oidc = process.env.VERCEL_OIDC_TOKEN;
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

/** The stored copy of a report, or undefined when there is none. */
async function storedReport(
  pathname: string
): Promise<StoredReport | undefined> {
  try {
    return await head(pathname);
  } catch (error) {
    if (error instanceof BlobNotFoundError) {
      return;
    }
    throw error;
  }
}

await main();
