import assert from "node:assert/strict";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  downloadAction,
  downloadReports,
  type ListPage,
  reportFileName,
} from "./download.ts";
import { uploadAction } from "./upload.ts";

const offlineError = /offline/u;

function reportsDir(): string {
  return mkdtempSync(join(tmpdir(), "sage-eval-download-"));
}

/** A fake Blob store: pages of two, and the files it was asked for. */
function fakeStore(files: Record<string, { body: string; uploadedAt: Date }>) {
  const fetched: string[] = [];
  const pathnames = Object.keys(files).sort();
  const listPage = ({ cursor }: { cursor?: string; prefix: string }) => {
    const start = cursor === undefined ? 0 : Number(cursor);
    const blobs = pathnames.slice(start, start + 2).map((pathname) => ({
      pathname,
      uploadedAt: files[pathname]?.uploadedAt ?? new Date(0),
    }));
    const more = start + 2 < pathnames.length;
    const page: ListPage = more
      ? { blobs, cursor: String(start + 2), hasMore: true }
      : { blobs, hasMore: false };
    return Promise.resolve(page);
  };
  const fetchReport = (pathname: string) => {
    fetched.push(pathname);
    return Promise.resolve(
      new TextEncoder().encode(files[pathname]?.body ?? "")
    );
  };
  return { fetched, fetchReport, listPage };
}

test("reportFileName keeps only files right under the prefix", () => {
  assert.equal(
    reportFileName("sage-evals/2026-12-02T035641Z-deep.sweep.json"),
    "2026-12-02T035641Z-deep.sweep.json"
  );
  assert.equal(reportFileName("reports/run.xml", "reports/"), "run.xml");
  for (const pathname of [
    "other/run.xml",
    "sage-evals/",
    "sage-evals/nested/run.xml",
    "sage-evals/.hidden",
    "sage-evals/..",
    "sage-evals-old/run.xml",
  ]) {
    assert.equal(reportFileName(pathname), undefined, pathname);
  }
});

test("a stored report replaces a local one only when it was uploaded later", () => {
  const stored = { uploadedAt: new Date(2000) };
  assert.equal(downloadAction(stored, undefined), "download");
  assert.equal(downloadAction(stored, { mtimeMs: 1000 }), "replace");
  assert.equal(downloadAction(stored, { mtimeMs: 2000 }), "skip");
  assert.equal(downloadAction(stored, { mtimeMs: 3000 }), "skip");
});

test("the download saves new reports, replaces older ones, and keeps newer ones", async () => {
  const dir = reportsDir();
  writeFileSync(join(dir, "older.json"), "old\n");
  utimesSync(join(dir, "older.json"), new Date(1000), new Date(1000));
  writeFileSync(join(dir, "newer.json"), "mine\n");
  utimesSync(join(dir, "newer.json"), new Date(9000), new Date(9000));
  const store = fakeStore({
    "sage-evals/a.json": { body: "a\n", uploadedAt: new Date(5000) },
    "sage-evals/nested/b.json": { body: "b\n", uploadedAt: new Date(5000) },
    "sage-evals/newer.json": { body: "theirs\n", uploadedAt: new Date(5000) },
    "sage-evals/older.json": { body: "new\n", uploadedAt: new Date(5000) },
    "sage-evals/z.json": { body: "z\n", uploadedAt: new Date(6000) },
  });
  const lines: string[] = [];
  const counts = await downloadReports({
    dir,
    ...store,
    log: (line) => lines.push(line),
  });

  assert.deepEqual(counts, { downloaded: 2, replaced: 1, skipped: 2 });
  assert.deepEqual(store.fetched, [
    "sage-evals/a.json",
    "sage-evals/older.json",
    "sage-evals/z.json",
  ]);
  assert.equal(readFileSync(join(dir, "older.json"), "utf8"), "new\n");
  assert.equal(readFileSync(join(dir, "newer.json"), "utf8"), "mine\n");
  assert.deepEqual(readdirSync(dir).sort(), [
    "a.json",
    "newer.json",
    "older.json",
    "z.json",
  ]);
  assert.deepEqual(lines, [
    "downloaded a.json",
    "skip sage-evals/nested/b.json (not a report file)",
    "skip newer.json",
    "replaced older.json",
    "downloaded z.json",
  ]);
});

test("a downloaded report gets its upload time, so the next upload and download skip it", async () => {
  const dir = reportsDir();
  const uploadedAt = new Date("2026-12-02T20:09:13.457Z");
  const store = fakeStore({
    "sage-evals/run.report.json": { body: "{}\n", uploadedAt },
  });
  await downloadReports({ dir, ...store, log: () => undefined });

  const local = statSync(join(dir, "run.report.json"));
  assert.equal(local.mtimeMs, uploadedAt.getTime());
  assert.equal(uploadAction(local, { uploadedAt }), "skip");

  const again = await downloadReports({ dir, ...store, log: () => undefined });
  assert.deepEqual(again, { downloaded: 0, replaced: 0, skipped: 1 });
  assert.equal(store.fetched.length, 1);
});

test("a download that fails leaves no file behind", async () => {
  const dir = reportsDir();
  await assert.rejects(
    downloadReports({
      dir,
      fetchReport: () => Promise.reject(new Error("offline")),
      listPage: () =>
        Promise.resolve({
          blobs: [{ pathname: "sage-evals/a.json", uploadedAt: new Date(1) }],
          hasMore: false,
        }),
      log: () => undefined,
    }),
    offlineError
  );
  assert.deepEqual(readdirSync(dir), []);
});
