import assert from "node:assert/strict";
import test from "node:test";

import { CliError, parseCli, URL_MESSAGE } from "./cli.ts";

const pattern7 = /needs a sweep id/u;
const pattern6 = /needs a sweep id/u;
const pattern5 = /Use one of them/u;

const pattern1 = /set by the runner/u;
const pattern2 = /Unknown option/u;
const pattern3 = /Unexpected argument/u;
const pattern4 = /needs a value/u;
const cloudValuePattern = /--cloud needs one of: claude, gateway/u;
const cloudNeedsValuePattern = /--cloud needs a value/u;

test("no arguments gives the default sweep", () => {
  assert.deepEqual(parseCli([]), {
    dryRun: false,
    eveFilters: [],
    help: false,
    sweep: "default",
    yes: false,
  });
});

test("--sweep, --dry-run, and --yes", () => {
  const options = parseCli(["--sweep", "smoke", "--dry-run", "--yes"]);
  assert.equal(options.sweep, "smoke");
  assert.equal(options.dryRun, true);
  assert.equal(options.yes, true);
  assert.equal(parseCli(["--sweep=screen"]).sweep, "screen");
  assert.equal(parseCli(["-y"]).yes, true);
  assert.equal(parseCli(["--help"]).help, true);
});

test("eve filters pass through in order", () => {
  const options = parseCli([
    "--tag",
    "example",
    "--exclude-tag=slow",
    "--strict",
    "--timeout",
    "60000",
  ]);
  assert.deepEqual(options.eveFilters, [
    "--tag",
    "example",
    "--exclude-tag",
    "slow",
    "--strict",
    "--timeout",
    "60000",
  ]);
});

test("the judge check cannot be skipped", () => {
  assert.throws(
    () => parseCli(["--skip-judge-check"]),
    (error: unknown) =>
      error instanceof CliError &&
      error.exitCode === 2 &&
      pattern2.test(error.message)
  );
});

test("--url is refused with the old message and exit code 2", () => {
  for (const argv of [["--url", "x"], ["--url=x"], ["--yes", "--url", "x"]]) {
    assert.throws(
      () => parseCli(argv),
      (error: unknown) =>
        error instanceof CliError &&
        error.exitCode === 2 &&
        error.message === URL_MESSAGE
    );
  }
  assert.equal(
    URL_MESSAGE,
    "make eval controls the target URL; do not pass --url in ARGS."
  );
});

test("options the runner owns, unknown options, and stray words are refused", () => {
  for (const argv of [
    ["--junit", "x.xml"],
    ["--list"],
    ["--json"],
    ["--max-concurrency", "4"],
  ]) {
    assert.throws(() => parseCli(argv), pattern1);
  }
  assert.throws(() => parseCli(["--bogus"]), pattern2);
  assert.throws(() => parseCli(["extraction"]), pattern3);
  assert.throws(() => parseCli(["--tag"]), pattern4);
  assert.throws(() => parseCli(["--tag", "--strict"]), pattern4);
});

test("--resume names the run to go on with, and --compare the finished sweep to read", () => {
  const id = "2026-11-10T031500Z-screen";
  assert.equal(parseCli(["--resume", id]).resume, id);
  assert.equal(parseCli([`--resume=${id}`]).resume, id);
  assert.equal(parseCli(["--compare", id]).compare, id);
  assert.equal(
    parseCli(["--sweep", "head-to-head", "--compare", id]).compare,
    id
  );
  assert.equal(parseCli([]).resume, undefined);
  assert.equal(parseCli([]).compare, undefined);
  assert.equal(parseCli(["--resume", id, "--yes", "--dry-run"]).yes, true);
});

test("--cloud picks the Claude plan or AI Gateway, and nothing else", () => {
  assert.equal(parseCli([]).cloud, undefined);
  assert.equal(parseCli(["--cloud", "gateway"]).cloud, "gateway");
  assert.equal(parseCli(["--cloud=claude"]).cloud, "claude");
  assert.throws(() => parseCli(["--cloud", "bedrock"]), cloudValuePattern);
  assert.throws(() => parseCli(["--cloud"]), cloudNeedsValuePattern);
});

test("a sweep id is a name, so a path or a missing value is refused", () => {
  for (const option of ["--resume", "--compare"]) {
    assert.throws(() => parseCli([option]), pattern4);
    assert.throws(() => parseCli([option, "--yes"]), pattern4);
    assert.throws(() => parseCli([option, "../elsewhere"]), pattern7);
    assert.throws(() => parseCli([option, "a/b"]), pattern6);
  }
});

test("one run cannot both resume a sweep and compare another", () => {
  assert.throws(
    () => parseCli(["--resume", "run-1", "--compare", "run-2"]),
    pattern5
  );
});
