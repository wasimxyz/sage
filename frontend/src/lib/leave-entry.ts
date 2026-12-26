/** What leaving the open entry has to know about it. */
export interface OpenEntry {
  /**
   * False with no editor on screen, or while data is being deleted. Nothing
   * saves then, and staying would leave no way to another screen.
   */
  canSave: () => boolean;
  /** A new entry that never saved, with nothing in its title or body. */
  isBlankNew: () => boolean;
  /**
   * False once a newer way out has started. A double click starts two, and so
   * does one change of address. Only the newest goes on. If the older one went
   * first, the save of the newer one could be refused after Sage had left, and
   * Sage would say it stayed.
   */
  isNewest: () => boolean;
  /** Saves what is not saved yet. False when some of it still is not. */
  save: () => Promise<boolean>;
  /** True when the last save was refused. */
  wasRefused: () => boolean;
}

/**
 * `kept` when the entry did not save and stays open, and `replaced` when a
 * newer way out decides instead.
 */
export type LeaveResult = "kept" | "replaced" | "went";

/**
 * Saves the open entry, then runs `go`, which puts another screen or entry in
 * its place. When a save is refused, `go` never runs, because going on would
 * drop the text. Only a blank new entry may go then: it has no text to drop.
 */
export async function leaveOnceSaved(
  entry: OpenEntry,
  go: () => Promise<void> | void
): Promise<LeaveResult> {
  // A key typed while a save is on its way is not in that save. That is not a
  // refusal, so save again until nothing is left.
  for (;;) {
    // biome-ignore lint/performance/noAwaitInLoops: each save has to answer before Sage knows whether another is needed
    const saved = await entry.save();
    if (!entry.isNewest()) {
      return "replaced";
    }
    if (saved || !entry.canSave()) {
      break;
    }
    if (entry.wasRefused()) {
      if (entry.isBlankNew()) {
        break;
      }
      return "kept";
    }
  }
  await go();
  return "went";
}
