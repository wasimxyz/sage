# The Touch ID Keychain mirror

This page explains how Touch ID opens the journal’s data key without your password. Sage keeps a copy of the key in the macOS Keychain and asks for Touch ID before it reads it. What protects that copy depends on whether the build carries a provisioning profile, and the code is `src/keychain.zig`.

## Why the mirror exists

Password unlock derives the wrapping key from what you type, and Touch ID has no password to derive from. So Sage stores a copy of the 32-byte data key in the Keychain when you turn on Touch ID with encryption on, or turn on encryption with Touch ID on.

With no password at all, this copy is the only everyday way in. The recovery key is the backup, as [Recovery](recovery.md) explains.

## The Keychain item

The item is a generic password. Its service is Sage’s app id (`com.wasimxyz.sage`, `com.wasimxyz.sage-local` in Sage Local, or `com.wasimxyz.sage-dev` in development).

A journal in `SAGE_DATA_DIR`, such as the throwaway one `make eval` or `make screenshots` opens, uses a service of its own instead: the app id, `.data-`, and a hash of that folder. So a throwaway journal never reads, replaces, or deletes your own item.

The copy lives in one of two keychains, each under its own account:

- **The data protection keychain**, account `journal-data-key-protected`: a build whose provisioning profile allows Sage’s Keychain entitlements stores the copy here.
- **The file-based login keychain**, account `journal-data-key`: every other build stores it here.

The separate accounts keep a request for one copy from ever matching the other.

## The data protection keychain

Here the item has two settings:

- **User presence**: macOS itself asks for Touch ID or your Mac login password before it releases the key.
- **This device only**: the item never syncs to other devices and cannot be read while the Mac is locked.

The read reuses the Touch ID prompt you answered. Sage passes that prompt’s context with the Keychain request, so macOS does not ask twice.

Apple’s Technical Note TN3137 says Keychain calls on macOS go to the file-based keychain unless they ask for the data protection keychain. So every call meant for this copy sets `kSecUseDataProtectionKeychain`, and a provisioning profile on its own would change nothing.

## Builds without a provisioning profile

macOS refuses the data protection keychain to a build without Keychain entitlements, and TN3137 says a provisioning profile must authorize those. A build without one, whether it is signed ad hoc or with a Developer ID, gets that refusal and falls back to a plain item in the login keychain.

That item has weaker guarantees:

- **No Touch ID check from macOS**: the item has no user-presence setting, so Sage’s own Touch ID prompt is the only Touch ID check.
- **Not tied to this device**: the file-based keychain accepts the this-device-only setting but does not store it, and on macOS 26 the item reads back without it.

TN3137 describes a file-based keychain as a file you can copy to another Mac and unlock with its password. On macOS 26.4 and later, that can also need a protected entropy file.

The login keychain is encrypted with your Mac login password, and a copy of `app.db` alone still holds no readable entries. Someone who has both your Mac login password and the login keychain file can read the data key.

FileVault matters here too. With encryption on, Touch ID on, no password, and FileVault off, Settings > Security warns that your Mac password is the only thing protecting the journal key.

## Reading the key

Touch ID unlock reads the copy right after its prompt succeeds:

1. Sage reads the login copy.
2. If there is none, it reads the data protection copy with the prompt’s context.
3. It checks the key against the journal, as [The key check](#the-key-check) explains.

The login copy comes first because a store always deletes it. A login copy that exists was written later, by an older Sage or by a build without a provisioning profile.

## Moving the copy

When Touch ID unlock reads a login copy, Sage tries to move it to the data protection keychain:

1. It adds the data protection copy.
2. It reads that copy back with the same prompt context and compares the two keys.
3. It deletes the login copy.

If any step fails, Sage removes the new copy and keeps the login one, and the unlock still goes through. A build without a provisioning profile is refused at step 1, so nothing changes.

## The copy stays on this Mac

Apple says items marked this device only “do not migrate to a new device”. So on a new Mac, the data protection copy is not there:

- With a password, unlock once with it, and Sage stores a new copy.
- With no password, unlock once with your recovery key, which stores a new copy too.

After a password unlock, Sage stores the copy only when the Keychain says it is missing. It asks with a request that cannot show a Touch ID prompt, and leaves the copy alone when the answer is unclear.

## The key check

`enc.key_check` holds a short, fixed text sealed with the data key. Sage writes it when you turn on encryption, and after an unlock with the password or the recovery key when it is missing or does not open.

A Touch ID unlock opens the check with the key it read. If the check fails, Sage deletes the Keychain copy and answers as if there were none, so the next password or recovery key unlock stores a good one.

An older Sage can write a login copy but cannot delete the data protection one, so a copy can hold an earlier data key. Entries written with it could never be read with the right one. A journal encrypted before Sage wrote the check skips it until the next unlock with the password or the recovery key.

## When the key is stored and deleted

- **Stored** when you turn on Touch ID with encryption on, or turn on encryption with Touch ID on
- **Stored again** after an unlock with the recovery key, and before the password is removed. If the write fails after a recovery unlock, the journal still opens, and Sage warns that Touch ID will not work next time.
- **Stored again** after an unlock with the password, when the copy is missing
- **Moved** to the data protection keychain by a Touch ID unlock, in a build with a provisioning profile
- **Deleted** from both keychains when you turn off Touch ID or turn off encryption, and when the key check refuses it
- **Left alone** when you change your password, because the data key does not change

Every store deletes both copies first, then writes one.

If the read fails, Touch ID unlock answers “Could not read the journal key. Use your password.”

With no password set, it answers “Could not read the journal key. Use your recovery key.” Turning Touch ID off and on again stores a fresh copy.

## Older versions of Sage

Versions of Sage from before the data protection keychain know only the login copy. After the copy moves, an older Sage finds none and asks for the password or the recovery key. There, an unlock with the recovery key stores a login copy, and so does turning Touch ID off and on.

That login copy is read first when you return to a newer Sage, and the key check makes sure it opens the journal. Turning Touch ID off in an older Sage deletes only the login copy, and the next store in a newer Sage deletes the other one.

## How the code talks to the Keychain

The Native SDK has no Keychain API, so `src/keychain.zig` calls Security.framework directly. It loads the framework at runtime and calls it through the Objective-C runtime in `src/objc.zig`. The web view cannot reach any of this, and only the bridge handlers in `src/main.zig` call it.

Each function has a version that takes the Keychain calls as an argument. The tests in `src/keychain.zig` pass a fake keychain, so they cover the data protection paths that a test build cannot reach.
