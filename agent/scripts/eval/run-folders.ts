// The names of the folders that belong to one run.
//
// Sweeps may run side by side, such as one for each cloud model. Each runner
// builds its own Sage (`sage.ts`) and its own Chat app roots (`overlay.ts`), and
// deletes them on the way out. So those folders end in the runner's process id,
// and no run deletes or rewrites what another one uses.
//
// A runner that was killed leaves its folders behind. The next runner deletes
// them, once no process has that id.

import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const ownerPattern = /-(?<pid>\d+)$/u;

/** True while a process has this id, whoever owns it. Signal 0 sends nothing. */
export function processRuns(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Deletes the folders in `parent` that start with `prefix` and end in the id of
 * a process that is gone. A name with no process id is left alone.
 */
export function removeLeftovers(
  parent: string,
  prefix: string,
  isRunning: (pid: number) => boolean = processRuns
): void {
  let names: string[];
  try {
    names = readdirSync(parent);
  } catch {
    // No folder yet, so nothing was left in it.
    return;
  }
  for (const name of names) {
    const pid = ownerPattern.exec(name)?.groups?.pid;
    if (
      name.startsWith(prefix) &&
      pid !== undefined &&
      !isRunning(Number(pid))
    ) {
      rmSync(join(parent, name), { force: true, recursive: true });
    }
  }
}
