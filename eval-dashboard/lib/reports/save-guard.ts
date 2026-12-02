import { mkdir, realpath, rename, writeFile } from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";

// What every file the dashboard writes shares: where the eval content lives,
// and the guard that lets a save through. The grading form's grades.jsonl and
// the training marks.jsonl both go through it. Saving is allowed only under
// `next dev`, and only inside the repo, or inside the eval content folder when
// `SAGE_EVAL_CONTENT` puts it elsewhere. A link in the path is followed first.

export const contentEnv = "SAGE_EVAL_CONTENT";

export function isSet(value: string | undefined): value is string {
  return value !== undefined && value.trim().length > 0;
}

/** Where the eval content is, and the folder a saved file must stay inside. */
export interface ContentLocation {
  /** The eval content folder: `agent/evals/content` next to the dashboard, or the folder in `SAGE_EVAL_CONTENT`. */
  contentDir: string;
  /** The repo that holds the dashboard: the folder above it. */
  repoDir: string;
  /** What a saved file must stay inside: the content folder when `SAGE_EVAL_CONTENT` names one, else the repo. */
  repoRoot: string;
}

export function contentLocation(
  env: Readonly<Record<string, string | undefined>>,
  cwd: string
): ContentLocation {
  const repoDir = resolve(cwd, "..");
  const content = env[contentEnv];
  if (isSet(content)) {
    const dir = resolve(cwd, content);
    return { contentDir: dir, repoDir, repoRoot: dir };
  }
  return {
    contentDir: join(repoDir, "agent", "evals", "content"),
    repoDir,
    repoRoot: repoDir,
  };
}

export function isInside(root: string, target: string): boolean {
  const path = relative(root, target);
  return (
    path === "" ||
    !(path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path))
  );
}

/** The real path of a file that may not exist yet: its nearest folder that does, with the rest added back. */
export async function realPathOf(path: string): Promise<string> {
  const rest: string[] = [];
  let current = resolve(path);
  for (;;) {
    try {
      // biome-ignore lint/performance/noAwaitInLoops: each step needs the failure of the one before it
      return join(await realpath(current), ...rest.reverse());
    } catch {
      const parent = dirname(current);
      if (parent === current) {
        return resolve(path);
      }
      rest.push(basename(current));
      current = parent;
    }
  }
}

export interface WriteGuardInput {
  /** The file to write. */
  filePath: string;
  /** `process.env.NODE_ENV`. Only `development`, which is what `next dev` sets, may save. */
  nodeEnv: string | undefined;
  /** What the refusals say, in the voice of the file: "Grades save only under…". */
  refusals: { outside: string; production: string };
  repoRoot: string;
}

export type WriteGuard =
  | { ok: false; reason: string }
  | { ok: true; path: string };

/**
 * Decides whether a file may be written. It refuses in any build but
 * `next dev`, and when the path, after links are followed, is outside the
 * repo. The file itself is checked too, so a link with its name cannot point
 * elsewhere.
 */
export async function guardWritePath(
  input: WriteGuardInput
): Promise<WriteGuard> {
  if (input.nodeEnv !== "development") {
    return { ok: false, reason: input.refusals.production };
  }
  const [root, path] = await Promise.all([
    realPathOf(input.repoRoot),
    realPathOf(input.filePath),
  ]);
  if (!isInside(root, path)) {
    return { ok: false, reason: input.refusals.outside };
  }
  return { ok: true, path };
}

/** Writes through a temporary file, so a crash never leaves half a file. */
export async function writeTextFile(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  await writeFile(temporary, text, "utf8");
  await rename(temporary, path);
}

/** Runs the tasks one at a time, so two quick saves cannot read the same old file. A failed task does not stop the next. */
export function writeQueue(): <T>(task: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const result = last.then(task, task);
    last = result.catch(() => undefined);
    return result;
  };
}
