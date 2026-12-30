import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  blobPathname,
  contentTypeFor,
  isBlobVariable,
  type ListPage,
  listReportFiles,
  requireBlobCredentials,
  uploadAction,
  uploadReports,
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

/** A report folder with these files, each last changed at the given time. */
function reportsDir(files: Record<string, number>): string {
  const dir = mkdtempSync(join(tmpdir(), "sage-eval-upload-"));
  for (const [name, changedAt] of Object.entries(files)) {
    writeFileSync(join(dir, name), "{}\n");
    utimesSync(join(dir, name), new Date(changedAt), new Date(changedAt));
  }
  return dir;
}

/** A fake Blob store: pages of two, and a record of what it was asked. */
function fakeStore(files: Record<string, number>) {
  const stored = new Map(Object.entries(files));
  const lists: string[] = [];
  const sent: string[] = [];
  const listPage = ({
    cursor,
    prefix,
  }: {
    cursor?: string;
    prefix: string;
  }) => {
    lists.push(prefix);
    const start = cursor === undefined ? 0 : Number(cursor);
    const all = [...stored].map(([pathname, uploadedAt]) => ({
      pathname,
      uploadedAt: new Date(uploadedAt),
    }));
    const blobs = all.slice(start, start + 2);
    const page: ListPage =
      start + 2 < all.length
        ? { blobs, cursor: String(start + 2), hasMore: true }
        : { blobs, hasMore: false };
    return Promise.resolve(page);
  };
  const putReport = ({
    action,
    pathname,
  }: {
    action: string;
    pathname: string;
  }) => {
    sent.push(`${action} ${pathname}`);
    return Promise.resolve();
  };
  return { listPage, lists, putReport, sent, stored };
}

test("the upload shows and sends only new and changed reports", async () => {
  const dir = reportsDir({
    "changed.json": 9000,
    "new.json": 1000,
    "older.json": 1000,
    "same.json": 5000,
  });
  const store = fakeStore({
    "sage-evals/changed.json": 5000,
    "sage-evals/elsewhere.json": 5000,
    "sage-evals/older.json": 5000,
    "sage-evals/same.json": 5000,
  });
  const lines: string[] = [];
  const questions: string[] = [];
  await uploadReports({
    ...store,
    confirm: (question) => {
      questions.push(question);
      assert.deepEqual(store.sent, []);
      return Promise.resolve(true);
    },
    dir,
    log: (line) => lines.push(line),
  });

  assert.deepEqual(questions, ["Upload them to Vercel Blob? [y/N] "]);
  assert.deepEqual(store.sent, [
    "replace sage-evals/changed.json",
    "upload sage-evals/new.json",
  ]);
  assert.deepEqual(lines, [
    `Eval reports to upload from ${dir}:`,
    "  changed  changed.json",
    "  new      new.json",
    "1 new, 1 changed, 2 already uploaded.",
    "replaced sage-evals/changed.json",
    "uploaded sage-evals/new.json",
    "Done. uploaded=1 replaced=1 skipped=2",
  ]);
  // Two pages before the question and two after it, however many files.
  assert.deepEqual(store.lists, new Array(4).fill("sage-evals/"));
});

test("the upload doesn't ask when Blob has every report", async () => {
  const dir = reportsDir({ "a.json": 1000, "b.json": 1000 });
  const store = fakeStore({ "evals/a.json": 5000, "evals/b.json": 5000 });
  const lines: string[] = [];
  await uploadReports({
    ...store,
    confirm: () => assert.fail("asked with nothing to upload"),
    dir,
    log: (line) => lines.push(line),
    prefix: "evals/",
  });
  assert.deepEqual(lines, [
    "Nothing to upload. Vercel Blob has all 2 eval reports.",
  ]);
  assert.deepEqual(store.lists, ["evals/"]);
  assert.deepEqual(store.sent, []);
});

test("the upload doesn't contact Blob with no reports, and sends nothing after a no", async () => {
  const store = fakeStore({});
  const lines: string[] = [];
  const log = (line: string) => lines.push(line);
  await uploadReports({
    ...store,
    confirm: () => assert.fail("asked with no reports"),
    dir: reportsDir({}),
    log,
  });
  assert.deepEqual(lines, ["No eval reports to upload."]);
  assert.deepEqual(store.lists, []);

  await uploadReports({
    ...store,
    confirm: () => Promise.resolve(false),
    dir: reportsDir({ "a.json": 1000 }),
    log,
  });
  assert.equal(lines.at(-1), "Skipping upload.");
  assert.deepEqual(store.sent, []);
});

test("a report that another run uploads while the question waits isn't sent again", async () => {
  const store = fakeStore({});
  const lines: string[] = [];
  await uploadReports({
    ...store,
    confirm: () => {
      store.stored.set("sage-evals/a.json", 5000);
      return Promise.resolve(true);
    },
    dir: reportsDir({ "a.json": 1000, "b.json": 1000 }),
    log: (line) => lines.push(line),
  });
  assert.deepEqual(store.sent, ["upload sage-evals/b.json"]);
  assert.equal(lines.at(-1), "Done. uploaded=1 replaced=0 skipped=1");
});
