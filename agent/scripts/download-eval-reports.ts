import { fileURLToPath } from "node:url";

import { get, list } from "@vercel/blob";

import { downloadReports } from "../evals/lib/download.ts";
import {
  defaultBlobPrefix,
  isBlobVariable,
  requireBlobCredentials,
} from "../evals/lib/upload.ts";
import { loadEvalEnv } from "./eval/env.ts";

// A value already set in the shell keeps its value. The download reads only
// the Blob settings and the report folder, so the gateway key in .env.local
// stays out of this process.
loadEvalEnv(
  fileURLToPath(new URL("..", import.meta.url)),
  process.env,
  isBlobVariable
);

const reportsDir =
  process.env.SAGE_EVAL_REPORTS ??
  fileURLToPath(new URL("../evals/reports", import.meta.url));
const prefix = process.env.SAGE_EVAL_BLOB_PREFIX ?? defaultBlobPrefix;
const access: "private" | "public" =
  process.env.SAGE_EVAL_BLOB_ACCESS === "public" ? "public" : "private";

async function fetchReport(pathname: string): Promise<Uint8Array> {
  const result = await get(pathname, { access, useCache: false });
  if (result === null || result.statusCode !== 200) {
    throw new Error(`Could not download ${pathname}.`);
  }
  return new Uint8Array(await new Response(result.stream).arrayBuffer());
}

requireBlobCredentials(process.env);
console.log(`Downloading eval reports to ${reportsDir}`);
const counts = await downloadReports({
  dir: reportsDir,
  fetchReport,
  listPage: list,
  prefix,
});
console.log(
  `Done. downloaded=${counts.downloaded} replaced=${counts.replaced} skipped=${counts.skipped}`
);
