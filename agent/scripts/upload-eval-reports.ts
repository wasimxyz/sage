import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { list, put } from "@vercel/blob";

import {
  contentTypeFor,
  defaultBlobPrefix,
  isBlobVariable,
  type PlannedUpload,
  requireBlobCredentials,
  uploadReports,
} from "../evals/lib/upload.ts";
import { loadEvalEnv } from "./eval/env.ts";

// A value already set in the shell keeps its value. The upload reads only the
// Blob settings and the report folder, so the gateway key in .env.local stays
// out of this process.
loadEvalEnv(
  fileURLToPath(new URL("..", import.meta.url)),
  process.env,
  isBlobVariable
);

// @vercel/blob retries a failed request 10 times, which takes 17 minutes or
// more with no network. The check runs before the question, so give up sooner.
process.env.VERCEL_BLOB_RETRIES ??= "3";

const reportsDir =
  process.env.SAGE_EVAL_REPORTS ??
  fileURLToPath(new URL("../evals/reports", import.meta.url));
const prefix = process.env.SAGE_EVAL_BLOB_PREFIX ?? defaultBlobPrefix;
const access: "private" | "public" =
  process.env.SAGE_EVAL_BLOB_ACCESS === "public" ? "public" : "private";

/** Asks on the terminal. No answer, such as Ctrl-D, counts as no. */
function confirm(question: string): Promise<boolean> {
  return new Promise((resolve) => {
    const lines = createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: false,
    });
    lines.once("close", () => resolve(false));
    lines.question(question, (answer) => {
      resolve(["y", "yes"].includes(answer.trim().toLowerCase()));
      lines.close();
    });
  });
}

async function putReport(report: PlannedUpload): Promise<void> {
  const body = readFileSync(report.filePath);
  await put(report.pathname, body, {
    access,
    addRandomSuffix: false,
    allowOverwrite: report.action === "replace",
    contentType: contentTypeFor(report.filePath),
    multipart: body.length > 4 * 1024 * 1024,
  });
}

try {
  requireBlobCredentials(process.env);
  await uploadReports({
    confirm,
    dir: reportsDir,
    listPage: list,
    prefix,
    putReport,
  });
} catch (error) {
  const reason = error instanceof Error ? error.message : String(error);
  console.error(`The Vercel Blob upload stopped: ${reason}`);
  console.error("Run make eval-upload to try again.");
  process.exitCode = 1;
}
