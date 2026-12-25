/**
 * Saves that must finish before Sage locks or quits. A locked Sage refuses
 * every save, so the core sends `lock:pending` first, the page runs these, and
 * it answers with `lock.saved`. The core waits about a second and then locks
 * anyway. A quit goes the same way, with `quit:pending` and `quit.saved`.
 */
type Save = () => Promise<unknown>;

const saves = new Set<Save>();

/** Adds a save to run before each lock or quit. Returns a function that removes it. */
export function registerBeforeLock(save: Save): () => void {
  saves.add(save);
  return () => {
    saves.delete(save);
  };
}

/**
 * Runs every registered save and waits for all of them. It never rejects: a
 * save that fails or throws must not keep the others, or the lock, waiting.
 */
export async function saveBeforeLock(): Promise<void> {
  await Promise.allSettled(
    Array.from(saves, async (save) => {
      await save();
    })
  );
}
