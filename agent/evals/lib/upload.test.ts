import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  blobPathname,
  contentTypeFor,
  isBlobVariable,
  listReportFiles,
  requireBlobCredentials,
  uploadAction,
} from "./upload.ts";

const credentialsError = /BLOB_READ_WRITE_TOKEN/u;

test("the Blob scripts read only the Blob settings from the env files", () => {
  assert.equal(isBlobVariable("BLOB_READ_WRITE_TOKEN"), true);
  assert.equal(isBlobVariable("SAGE_EVAL_REPORTS"), true);
  assert.equal(isBlobVariable("VERCEL_OIDC_TOKEN"), true);
  assert.equal(isBlobVariable("AI_GATEWAY_API_KEY"), false);
});

test("the Blob scripts need a token, or a store id with an OIDC token", () => {
  assert.doesNotThrow(() =>
    requireBlobCredentials({ BLOB_READ_WRITE_TOKEN: "token" })
  );
  assert.doesNotThrow(() =>
    requireBlobCredentials({
      BLOB_STORE_ID: "store",
      VERCEL_OIDC_TOKEN: "oidc",
    })
  );
  assert.throws(
    () => requireBlobCredentials({ BLOB_STORE_ID: "store" }),
    credentialsError
  );
  assert.throws(
    () => requireBlobCredentials({ BLOB_READ_WRITE_TOKEN: "" }),
    credentialsError
  );
});

test("listReportFiles skips gitignore and hidden files", () => {
  const dir = mkdtempSync(join(tmpdir(), "sage-eval-reports-"));
  writeFileSync(join(dir, ".gitignore"), "*\n");
  writeFileSync(join(dir, "run.xml"), "<testsuite/>\n");
  writeFileSync(join(dir, "run.manifest.json"), "{}\n");
  mkdirSync(join(dir, "nested"), { recursive: true });
  const listed = listReportFiles(dir).map((path) => path.slice(dir.length + 1));
  assert.deepEqual(listed, ["run.manifest.json", "run.xml"]);
});

test("listReportFiles lists the setup reports, the sweep summary, and the Sage log and manifest of a run", () => {
  const dir = mkdtempSync(join(tmpdir(), "sage-eval-reports-"));
  const stem = "2026-11-10T031500Z-smoke";
  writeFileSync(join(dir, `${stem}__a1b2c3d4e5.report.json`), "{}\n");
  writeFileSync(join(dir, `${stem}.sweep.json`), "{}\n");
  writeFileSync(
    join(dir, `${stem}__0123456789__sam-example.sage.log`),
    "log\n"
  );
  writeFileSync(
    join(dir, `${stem}__0123456789__sam-example.manifest.json`),
    "{}\n"
  );
  const listed = listReportFiles(dir).map((path) => path.slice(dir.length + 1));
  assert.deepEqual(listed, [
    `${stem}.sweep.json`,
    `${stem}__0123456789__sam-example.manifest.json`,
    `${stem}__0123456789__sam-example.sage.log`,
    `${stem}__a1b2c3d4e5.report.json`,
  ]);
});

test("listReportFiles returns an empty list when the folder is missing", () => {
  assert.deepEqual(
    listReportFiles(join(tmpdir(), "sage-eval-reports-missing")),
    []
  );
});

test("blobPathname keeps the local file name under sage-evals", () => {
  assert.equal(
    blobPathname(
      "/tmp/reports/qwen3_8b__nomic-embed-text__qwen3_8b__20260915T071658Z.xml"
    ),
    "sage-evals/qwen3_8b__nomic-embed-text__qwen3_8b__20260915T071658Z.xml"
  );
});

test("blobPathname keeps the setup report and sweep summary names", () => {
  assert.equal(
    blobPathname(
      "/tmp/reports/2026-11-10T031500Z-smoke__a1b2c3d4e5.report.json"
    ),
    "sage-evals/2026-11-10T031500Z-smoke__a1b2c3d4e5.report.json"
  );
  assert.equal(
    blobPathname("/tmp/reports/2026-11-10T031500Z-smoke.sweep.json"),
    "sage-evals/2026-11-10T031500Z-smoke.sweep.json"
  );
});

test("contentTypeFor maps report extensions", () => {
  assert.equal(contentTypeFor("run.xml"), "application/xml");
  assert.equal(contentTypeFor("run.manifest.json"), "application/json");
  assert.equal(contentTypeFor("run.report.json"), "application/json");
  assert.equal(contentTypeFor("run.sweep.json"), "application/json");
  assert.equal(contentTypeFor("run.sage.log"), "text/plain; charset=utf-8");
});

test("uploadAction uploads a new name, replaces a file that changed after its upload, and skips the rest", () => {
  const uploadedAt = new Date("2026-12-02T13:40:00Z");
  assert.equal(
    uploadAction({ mtimeMs: uploadedAt.getTime() }, undefined),
    "upload"
  );
  // A resumed sweep wrote its report again after the first upload.
  assert.equal(
    uploadAction({ mtimeMs: uploadedAt.getTime() + 60_000 }, { uploadedAt }),
    "replace"
  );
  assert.equal(
    uploadAction({ mtimeMs: uploadedAt.getTime() - 60_000 }, { uploadedAt }),
    "skip"
  );
  assert.equal(
    uploadAction({ mtimeMs: uploadedAt.getTime() }, { uploadedAt }),
    "skip"
  );
});
