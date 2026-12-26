import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { shouldKeepLockScreen, showsEncryptionControls } from "./lock-state.ts";

const securitySettings = readFileSync(
  new URL("../components/settings-security.tsx", import.meta.url),
  "utf8"
);
const disablesControlsOnlyThen =
  /if \(!showsEncryptionControls\(status\)\) \{\s*return \(\s*<SettingsRow\s+description="Turn on Touch ID or set a password to enable encryption\."/u;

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

test("Settings shows the encryption controls when the journal is encrypted", () => {
  const off = { encrypted: false, passwordSet: false, touchIdEnabled: false };
  assert.equal(showsEncryptionControls(off), false);
  assert.equal(showsEncryptionControls({ ...off, passwordSet: true }), true);
  assert.equal(showsEncryptionControls({ ...off, touchIdEnabled: true }), true);
  // The recovery key opened a journal whose lock settings are gone.
  assert.equal(showsEncryptionControls({ ...off, encrypted: true }), true);
  assert.equal(disablesControlsOnlyThen.test(securitySettings), true);
});
