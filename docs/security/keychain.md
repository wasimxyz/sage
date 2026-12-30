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

Release builds carry a profile from `scripts/profiles/`, and so does Sage Local when you sign it with a Developer ID from Sage’s team, as [Signing and notarization](../signing.md#the-provisioning-profiles) explains. `make dev`, test builds, ad hoc builds, and builds another team signs don’t.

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

1. Sage reads the login copy and checks that its key opens the journal, as [Checking the key](#checking-the-key) explains.
2. If the login copy can’t be read, or its key doesn’t open the journal, Sage reads the data protection copy with the prompt’s context and checks it the same way.
3. Sage deletes each copy whose key doesn’t open the journal.

The login copy comes first because a store always deletes it. A login copy that exists was written later, by an older Sage or by a build without a provisioning profile. A wrong login copy never costs a good data protection one, because that copy still gets its turn.

## Moving the copy

When Touch ID unlock reads a login copy, Sage tries to move it to the data protection keychain:

1. It deletes any data protection copy, which is older than the login copy.
2. It adds the data protection copy.
3. It reads that copy back with the same prompt context and compares the two keys.
4. It deletes the login copy.

If any step fails, Sage removes the new copy and keeps the login one, and the unlock still goes through. A build without a provisioning profile is refused at step 2, so nothing changes.

## The copy stays on this Mac

Apple says items marked this device only “do not migrate to a new device”. So on a new Mac, the data protection copy is not there:

- With a password, unlock once with it, and Sage stores a new copy.
- With no password, unlock once with your recovery key, which stores a new copy too.

With encryption on, Touch ID on, and no password, Settings > Security says so ahead of time: “On a new Mac, Touch ID may not work until you unlock once with your recovery key.” It says “may” because a build without a provisioning profile keeps the copy in the login keychain, and that file can be copied to a new Mac.

After a password unlock, Sage stores the copy only when the Keychain says it is missing. It asks with a request that cannot show a Touch ID prompt, and leaves the copy alone when the answer is unclear.

## Checking the key

A Keychain copy can hold the wrong key. An older Sage can write a login copy but cannot delete the data protection one, and any program running as you can add a login copy. Entries written with a wrong key could never be read with the right one, so Sage checks each key before it uses it.

`enc.key_check` holds a short, fixed text sealed with the data key. Sage writes it when you turn on encryption, and after an unlock with the password or the recovery key when it is missing or does not open.

For a key read from the Keychain, Sage decides in this order:

1. A key that opens the key check opens the journal.
2. Otherwise Sage tries the key on up to eight stored fields of every kind it encrypts, such as titles, entry text, and chat messages. Some of them could be damaged. Fields over 64 KB are left out.
3. With no key check yet, a key that opens any of them opens the journal, and Sage writes the key check for it.
4. A key that fails the key check has to open more than half of them, or half when no key slot is left. Sage replaces the key check only when the key opened them all.
5. With no encrypted field to try, a key is let through when there is no key check yet, and refused when it fails the check.

Step 3 is for a journal encrypted by Sage 0.6.5 or older, which wrote no key check. Step 4 is for a check that is damaged, or one that such a Sage left behind for an earlier key. Turning encryption off and on in that Sage keeps the old check.

Step 5 is stricter while a request to turn encryption off waits, because Sage then goes on to rewrite every field. The key has to open that request. Sage 0.6.9 and older did not seal theirs, so [the password or the recovery key](recovery.md#sage-quits-while-turning-encryption-off) finishes one of those.

A refused copy is deleted, and Touch ID unlock answers as if there were none. The next unlock with the password or the recovery key stores a good one.

## When the key is stored and deleted

- **Stored** when you turn on Touch ID with encryption on, or turn on encryption with Touch ID on
- **Stored again** after an unlock with the recovery key, and before the password is removed. If the write fails after a recovery unlock, the journal still opens, and Sage warns that Touch ID will not work next time.
- **Stored again** after an unlock with the password, when the copy is missing
- **Moved** to the data protection keychain by a Touch ID unlock, in a build with a provisioning profile
- **Deleted** from both keychains when you turn off Touch ID or turn off encryption. Before Touch ID goes off, Sage checks that the password opens the password slot. If it does not, Sage stores that slot again first, because this copy may be the last one of the key.
- **Deleted** at launch when Touch ID or encryption is off, in case an older Sage or a build without a provisioning profile left a copy it couldn’t reach
- **Deleted**, one copy at a time, when its key doesn’t open the journal
- **Left alone** when you change your password, because the data key does not change

Every store deletes both copies first, then writes one.

If the read fails, Touch ID unlock names what can still open the journal:

- With a password slot: “Could not read the journal key. Use your password.”
- With only a recovery key: “Could not read the journal key. Use your recovery key.”
- With neither: “Could not read the journal key. Restore your journal from a backup.”

Turning Touch ID off and on again stores a fresh copy.

## Older versions of Sage

Sage 0.6.5 and older know only the login copy. They can still open a journal that Sage 0.6.6 opened, but not one that a newer Sage opened, as [Recovery](recovery.md#you-open-the-journal-in-an-older-sage) explains.

After the copy moves, an older Sage finds none and asks for the password or the recovery key. There, an unlock with the recovery key stores a login copy, and so does turning Touch ID off and on.

That login copy is read first when you return to a newer Sage, and its key is checked like any other. Turning Touch ID off in an older Sage deletes only the login copy. The newer Sage deletes the other one at its next launch.

## How the code talks to the Keychain

The Native SDK has no Keychain API, so `src/keychain.zig` calls Security.framework directly. It loads the framework at runtime and calls it through the Objective-C runtime in `src/objc.zig`. The web view cannot reach any of this, and only the bridge handlers in `src/main.zig` call it.

Each function has a version that takes the Keychain calls as an argument. The tests in `src/keychain.zig` pass a fake keychain, so they cover the data protection paths that a test build cannot reach.
