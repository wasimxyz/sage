// Stops packaged Chat once its Sage is gone.
//
// Sage stops Chat when it quits or locks. A Sage that crashes or is force-quit
// can't, and the Chat it leaves behind would hold the Chat port, so the next
// Sage could not start its own. It would also keep the token and the world key
// in memory.

const CHECK_MS = 1000;
// macOS hands a process to launchd when its parent exits.
const LAUNCHD_PID = 1;

/** Exits this process when the one that started it has exited. */
export function stopWithParent(): void {
  const parent = process.ppid;
  setInterval(() => {
    // The parent may already be gone when Chat starts.
    if (parent === LAUNCHD_PID || process.ppid !== parent) {
      process.exit();
    }
  }, CHECK_MS).unref();
}
