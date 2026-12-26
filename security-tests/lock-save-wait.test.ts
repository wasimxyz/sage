// Before a lock, Sage gives the page a moment to save the open entry. The
// journal is still unlocked during that wait, so the wait must always end, and
// it must not hold up the lock when the Mac goes to sleep. The Zig tests in
// src/main.zig and src/session_lock.zig cover the behavior, but they run with
// no page and no clock. These checks pin what they cannot reach.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

/** A Zig file without its tests, which start and end the wait by hand. */
function shipped(path: string): string {
  const source = readFileSync(join(repoRoot, path), "utf8");
  return source.replace(/\ntest "[^\n]*\{\n[\s\S]*?\n\}(?=\n)/gu, "");
}

const main = shipped("src/main.zig");
const sessionLock = shipped("src/session_lock.zig");

function count(text: string, part: string): number {
  return text.split(part).length - 1;
}

/** One top-level Zig function, from its name to its closing brace. */
function zigFunction(source: string, name: string): string {
  const start = source.indexOf(`\nfn ${name}(`);
  const end = source.indexOf("\n}\n", start);
  assert.ok(start >= 0 && end > start, `could not slice \`${name}\``);
  return source.slice(start, end);
}

test("a lock waits for the page for one second at most, and only once", () => {
  assert.match(main, /^const lock_save_wait_seconds: f64 = 1;$/mu);
  assert.equal(count(main, "session_lock.startSaveWait("), 1);
  assert.equal(count(main, "lock_waits_for_page = true"), 1);
  // A second request during the wait returns before it could start the clock
  // again.
  assert.match(
    zigFunction(main, "sessionLock"),
    /if \(!self\.lock\.unlocked or self\.lock_waits_for_page\) return;\s*if \(askPageToSave\(self\)\) \{\s*self\.lock_waits_for_page = true;\s*return;\s*\}\s*finishSessionLock\(self\);/u
  );
});

test("the clock starts before Sage asks the page, and Sage never waits without one", () => {
  const ask = zigFunction(main, "askPageToSave");
  const clock = ask.indexOf(
    "if (!session_lock.startSaveWait(lock_save_wait_seconds)) return false;"
  );
  const pending = ask.indexOf('emitWindowEvent(1, "lock:pending"');
  assert.ok(clock > 0, "askPageToSave can wait with no clock.");
  assert.ok(pending > clock, "Sage asks the page before the clock starts.");
  assert.equal(count(main, '"lock:pending"'), 1);

  assert.match(
    sessionLock,
    /pub fn startSaveWait\(seconds: f64\) bool \{\s*if \(!installed\) return false;/u
  );
  // The common modes, so an open menu or dialog does not stop the clock.
  assert.ok(
    zigFunction(sessionLock, "saveWaitModes").includes(
      '"kCFRunLoopCommonModes"'
    )
  );
});

test("a Mac that goes to sleep locks Sage at once", () => {
  assert.ok(
    zigFunction(sessionLock, "lockOnMainImp").includes(
      "if (isWillSleep(notification)) next.on_sleep(context) else next.on_lock(context);"
    )
  );
  assert.ok(main.includes(".on_sleep = onMacSleep,"));
  assert.match(
    main,
    /fn onMacSleep\(context: \*anyopaque\) void \{[^}]*sleepLock\(self\);/u
  );
  assert.match(
    zigFunction(main, "sleepLock"),
    /\{\s*if \(beginLock\(self\)\) finishSessionLock\(self\);$/u
  );
  assert.doesNotMatch(zigFunction(main, "beginLock"), /askPageToSave/u);
});
