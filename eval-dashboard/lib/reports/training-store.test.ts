import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

import { guardWritePath } from "./save-guard.ts";
import { sampleMarks } from "./sweep-samples.ts";
import {
  markId,
  parseMarkLine,
  serializeMark,
  type TrainingMark,
} from "./training.ts";
import {
  guardMarksPath,
  readMarks,
  readMarksFile,
  readSystemPrompt,
  removeMark,
  saveMarks,
  sha12,
  trainingLocation,
} from "./training-store.ts";

const roots: string[] = [];

after(async () => {
  await Promise.all(
    roots.map((root) => rm(root, { force: true, recursive: true }))
  );
});

/** A folder shaped like the repo, with the eval content folder in it, and a folder outside it. */
async function makeRepo(): Promise<{
  contentDir: string;
  dir: string;
  outside: string;
  repoRoot: string;
}> {
  const base = await mkdtemp(join(tmpdir(), "sage-training-test-"));
  roots.push(base);
  const repoRoot = join(base, "repo");
  const contentDir = join(repoRoot, "agent", "evals", "content");
  const dir = join(contentDir, "training");
  const outside = join(base, "outside");
  await mkdir(dir, { recursive: true });
  await mkdir(outside, { recursive: true });
  return { contentDir, dir, outside, repoRoot };
}

function mark(overrides: Partial<TrainingMark> = {}): TrainingMark {
  const base = {
    expect: "venting",
    itemId: "engaged/opener/rent-panic",
    markedAt: "2026-12-01T10:00:00.000Z",
    person: "engaged",
    repeat: 1,
    setupId: "3f9a1c7b2e",
    source: "reader" as const,
    sweepId: "2026-11-09-screen",
    turn: 2,
    type: "good" as const,
    ...overrides,
  };
  return { ...base, id: markId(base) };
}

test("the training folder is next to the dashboard, in the content folder, or where the environment says", () => {
  assert.deepEqual(trainingLocation({}, "/work/sage/eval-dashboard"), {
    contentDir: "/work/sage/agent/evals/content",
    dir: "/work/sage/agent/evals/content/training",
    repoDir: "/work/sage",
    repoRoot: "/work/sage",
  });
  assert.deepEqual(
    trainingLocation(
      { SAGE_EVAL_CONTENT: "../../sage-evals" },
      "/work/sage/eval-dashboard"
    ),
    {
      contentDir: "/work/sage-evals",
      dir: "/work/sage-evals/training",
      repoDir: "/work/sage",
      repoRoot: "/work/sage-evals",
    }
  );
  assert.equal(
    trainingLocation(
      { SAGE_EVAL_TRAINING: "../tmp/marks" },
      "/work/sage/eval-dashboard"
    ).dir,
    "/work/sage/tmp/marks"
  );
  assert.equal(
    trainingLocation({ SAGE_EVAL_TRAINING: "  " }, "/work/sage/eval-dashboard")
      .dir,
    "/work/sage/agent/evals/content/training"
  );
});

test("the guard allows a save under next dev, inside the repo", async () => {
  const { dir, repoRoot } = await makeRepo();
  const guard = await guardMarksPath({ dir, nodeEnv: "development", repoRoot });
  assert.equal(guard.ok, true);
  if (guard.ok) {
    assert.ok(guard.marksPath.endsWith(join("training", "marks.jsonl")));
  }
});

test("the guard refuses in a production build and when the mode is unknown", async () => {
  const { dir, repoRoot } = await makeRepo();
  for (const nodeEnv of ["production", "test", "", undefined]) {
    // biome-ignore lint/performance/noAwaitInLoops: each mode is its own check
    const guard = await guardMarksPath({ dir, nodeEnv, repoRoot });
    assert.equal(guard.ok, false, String(nodeEnv));
    if (!guard.ok) {
      assert.equal(
        guard.reason,
        "Marking saves only under make eval-dashboard-dev."
      );
    }
  }
});

test("the guard refuses a folder outside the repo, a link out of it, and a marks file that is a link", async () => {
  const { dir, outside, repoRoot } = await makeRepo();
  const out = await guardMarksPath({
    dir: outside,
    nodeEnv: "development",
    repoRoot,
  });
  assert.equal(out.ok, false);
  if (!out.ok) {
    assert.ok(out.reason.includes("outside the repo"));
  }
  const climbing = await guardMarksPath({
    dir: join(repoRoot, "..", "outside"),
    nodeEnv: "development",
    repoRoot,
  });
  assert.equal(climbing.ok, false);

  const linked = join(repoRoot, "linked");
  await symlink(outside, linked);
  const folder = await guardMarksPath({
    dir: linked,
    nodeEnv: "development",
    repoRoot,
  });
  assert.equal(folder.ok, false);

  await writeFile(join(outside, "elsewhere.jsonl"), "");
  await symlink(join(outside, "elsewhere.jsonl"), join(dir, "marks.jsonl"));
  const file = await guardMarksPath({ dir, nodeEnv: "development", repoRoot });
  assert.equal(file.ok, false);
});

test("the guard allows a folder that does not exist yet, inside the repo", async () => {
  const { repoRoot } = await makeRepo();
  const guard = await guardMarksPath({
    dir: join(repoRoot, "agent", "evals", "new", "training"),
    nodeEnv: "development",
    repoRoot,
  });
  assert.equal(guard.ok, true);
});

test("the shared guard speaks in the words of each file", async () => {
  const { repoRoot } = await makeRepo();
  const guard = await guardWritePath({
    filePath: join(repoRoot, "x.json"),
    nodeEnv: "production",
    refusals: { outside: "Out.", production: "Only in dev." },
    repoRoot,
  });
  assert.deepEqual(guard, { ok: false, reason: "Only in dev." });
});

test("a missing marks file reads as none, and an empty one as an empty list", async () => {
  const { dir } = await makeRepo();
  assert.equal(await readMarksFile(dir), undefined);
  assert.deepEqual(await readMarks(dir), []);
  await writeFile(join(dir, "marks.jsonl"), "");
  assert.deepEqual(await readMarksFile(dir), []);
});

test("saveMarks writes a line, then replaces it, and keeps the other replies", async () => {
  const { dir, repoRoot } = await makeRepo();
  const request = { dir, nodeEnv: "development", repoRoot };
  assert.deepEqual(await saveMarks({ ...request, marks: [mark()] }), {
    ok: true,
  });
  await saveMarks({ ...request, marks: [mark({ turn: 4 })] });
  await saveMarks({ ...request, marks: [mark({ type: "bad" })] });
  const text = await readFile(join(dir, "marks.jsonl"), "utf8");
  assert.equal(text.trim().split("\n").length, 2);
  const read = await readMarks(dir);
  assert.deepEqual(
    read.map((one) => [one.turn, one.type]),
    [
      [2, "bad"],
      [4, "good"],
    ]
  );
});

test("saveMarks writes many marks in one go, a pair among them", async () => {
  const { dir, repoRoot } = await makeRepo();
  const marks = sampleMarks().map((raw) => {
    const read = parseMarkLine(JSON.stringify(raw));
    assert.ok(read);
    return read;
  });
  const result = await saveMarks({
    dir,
    marks,
    nodeEnv: "development",
    repoRoot,
  });
  assert.equal(result.ok, true);
  assert.equal((await readMarks(dir)).length, marks.length);
});

test("saveMarks writes nothing in a production build", async () => {
  const { dir, repoRoot } = await makeRepo();
  const result = await saveMarks({
    dir,
    marks: [mark()],
    nodeEnv: "production",
    repoRoot,
  });
  assert.equal(result.ok, false);
  await assert.rejects(readFile(join(dir, "marks.jsonl"), "utf8"));
});

test("saveMarks writes nothing outside the repo", async () => {
  const { outside, repoRoot } = await makeRepo();
  const result = await saveMarks({
    dir: outside,
    marks: [mark()],
    nodeEnv: "development",
    repoRoot,
  });
  assert.equal(result.ok, false);
  await assert.rejects(readFile(join(outside, "marks.jsonl"), "utf8"));
});

test("saveMarks keeps every mark when saves arrive together", async () => {
  const { dir, repoRoot } = await makeRepo();
  const results = await Promise.all(
    [2, 4, 6, 8, 10, 12].map((turn) =>
      saveMarks({
        dir,
        marks: [mark({ turn })],
        nodeEnv: "development",
        repoRoot,
      })
    )
  );
  assert.ok(results.every((result) => result.ok));
  assert.deepEqual(
    (await readMarks(dir)).map((one) => one.turn).sort((x, y) => x - y),
    [2, 4, 6, 8, 10, 12]
  );
});

test("saveMarks leaves the lines it cannot read in the file", async () => {
  const { dir, repoRoot } = await makeRepo();
  await writeFile(
    join(dir, "marks.jsonl"),
    `{"from":"a newer dashboard"}\n${serializeMark(mark())}\n`
  );
  await saveMarks({
    dir,
    marks: [mark({ type: "bad" })],
    nodeEnv: "development",
    repoRoot,
  });
  const lines = (await readFile(join(dir, "marks.jsonl"), "utf8"))
    .trim()
    .split("\n");
  assert.equal(lines[0], '{"from":"a newer dashboard"}');
  assert.equal(parseMarkLine(lines[1] ?? "")?.type, "bad");
});

test("removeMark removes one reply's line and keeps the rest", async () => {
  const { dir, repoRoot } = await makeRepo();
  const request = { dir, nodeEnv: "development", repoRoot };
  await saveMarks({ ...request, marks: [mark(), mark({ turn: 4 })] });
  assert.deepEqual(await removeMark({ ...request, id: mark().id }), {
    ok: true,
  });
  assert.deepEqual(
    (await readMarks(dir)).map((one) => one.turn),
    [4]
  );
  // A reply with no mark is already unmarked, and the file is not rewritten.
  assert.deepEqual(await removeMark({ ...request, id: "nothing" }), {
    ok: true,
  });
  assert.equal((await readMarks(dir)).length, 1);
});

test("removeMark writes nothing in a production build or outside the repo", async () => {
  const { dir, outside, repoRoot } = await makeRepo();
  await saveMarks({
    dir,
    marks: [mark()],
    nodeEnv: "development",
    repoRoot,
  });
  const production = await removeMark({
    dir,
    id: mark().id,
    nodeEnv: "production",
    repoRoot,
  });
  assert.equal(production.ok, false);
  assert.equal((await readMarks(dir)).length, 1);
  const elsewhere = await removeMark({
    dir: outside,
    id: mark().id,
    nodeEnv: "development",
    repoRoot,
  });
  assert.equal(elsewhere.ok, false);
});

test("the Chat prompt is read from the live instructions, or from prompts/ in the content, when its sha matches", async () => {
  const { contentDir, repoRoot } = await makeRepo();
  const live = "You are Sage. Be brief.\n";
  const named = "You are Sage, version two.\n";
  await mkdir(join(repoRoot, "agent", "agent"), { recursive: true });
  await writeFile(join(repoRoot, "agent", "agent", "instructions.md"), live);
  await mkdir(join(contentDir, "prompts"), { recursive: true });
  await writeFile(join(contentDir, "prompts", "companion-v2.md"), named);
  const location = { contentDir, repoDir: repoRoot };
  const report = (prompt: string, chat: string) => ({
    promptShas: { chat, dream: null },
    setup: { prompt },
  });
  assert.equal(
    await readSystemPrompt(location, report("baseline", sha12(live)) as never),
    live
  );
  assert.equal(
    await readSystemPrompt(
      location,
      report("companion-v2", sha12(named)) as never
    ),
    named
  );
});

test("the Chat prompt is left out when the file changed since the sweep, is missing, or its name climbs out", async () => {
  const { contentDir, repoRoot } = await makeRepo();
  await mkdir(join(contentDir, "prompts"), { recursive: true });
  await writeFile(
    join(contentDir, "prompts", "companion-v2.md"),
    "New text.\n"
  );
  await writeFile(join(repoRoot, "secret.md"), "Not a prompt.\n");
  const location = { contentDir, repoDir: repoRoot };
  const report = (prompt: string, chat: string) =>
    ({ promptShas: { chat, dream: null }, setup: { prompt } }) as never;
  assert.equal(
    await readSystemPrompt(
      location,
      report("companion-v2", sha12("Old text.\n"))
    ),
    undefined
  );
  assert.equal(
    await readSystemPrompt(location, report("gone", sha12("x"))),
    undefined
  );
  assert.equal(
    await readSystemPrompt(location, report("baseline", sha12("x"))),
    undefined
  );
  assert.equal(
    await readSystemPrompt(
      location,
      report("../../../secret", sha12("Not a prompt.\n"))
    ),
    undefined
  );
  assert.equal(
    await readSystemPrompt(location, report("a/b", sha12("x"))),
    undefined
  );
});

test("sha12 is the first twelve hex digits of the sha256, as the runner writes", () => {
  assert.equal(sha12("hello"), "2cf24dba5fb0");
});
