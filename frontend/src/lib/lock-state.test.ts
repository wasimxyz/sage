import assert from "node:assert/strict";
import test from "node:test";

import { shouldKeepLockScreen } from "./lock-state.ts";

test("keeps the lock screen when lock status cannot be read", () => {
  assert.equal(
    shouldKeepLockScreen(null, "Could not check lock status."),
    true
  );
  assert.equal(
    shouldKeepLockScreen({ unlocked: true }, "Status failed."),
    true
  );
});

test("does not keep the lock screen while status is still loading", () => {
  assert.equal(shouldKeepLockScreen(null, null), false);
});

test("keeps the lock screen until Sage is unlocked", () => {
  assert.equal(shouldKeepLockScreen({ unlocked: false }, null), true);
  assert.equal(shouldKeepLockScreen({ unlocked: true }, null), false);
});

test("keeps the lock screen for a locked journal with no password or Touch ID", () => {
  // An encrypted journal whose lock settings are gone reads as `enabled: false`.
  const status = { enabled: false, unlocked: false };
  assert.equal(shouldKeepLockScreen(status, null), true);
});
