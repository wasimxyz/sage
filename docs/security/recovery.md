# Recovery

This page lists what can go wrong with the lock and encryption, what you see in each case, and how to get back in. Read it before you rely on encryption with real entries.

## The recovery key

A recovery key is 24 letters and numbers that Sage generates and shows once. You can make one in Settings > Security. You must make one to encrypt with Touch ID alone, or to remove your password from an encrypted journal.

Save it somewhere safe, such as a password manager or a sheet of paper. Sage asks you to type it back before it counts.

The key opens a second wrapped copy of the data key, as [Encryption at rest](encryption.md#the-key-slots) explains. **Make a new recovery key** replaces it, and the old one stops working. Sage does not store the key itself, so it cannot show it to you again.

## You forget your password

What you can do depends on whether encryption is on, and on what else still opens Sage.

**With a recovery key**, you can set a new password without the old one:

1. Enter any password on the lock screen. **Use recovery key** shows after an unlock fails.
2. Choose **Use recovery key** and type the key. Sage unlocks.
3. Make a new recovery key when Sage asks, since the one you typed is no longer secret.
4. Set a new password in Settings > Security before Sage locks again.

**With Touch ID on**, Touch ID still opens Sage, with or without encryption. You can read, write, and export as before. Sage still asks for the password you forgot when you change or remove it, turn off Touch ID, the lock, or encryption, or make a new recovery key.

If you have no recovery key either, Touch ID is the only way in. Export your journal in Settings > Data while it still works.

**With encryption on and neither of them**, your entries cannot be recovered. The data key is wrapped with a key made from your password, and Sage has no other copy. Settings warns about this when you turn encryption on, and offers to make a recovery key afterward.

**With encryption off and no Touch ID**, Sage cannot open the journal either. Recovery keys exist only with encryption on, and Sage has no way to reset a password. The text is not lost, because the entries and chats in `app.db` stay readable with encryption off, as [The app lock](lock.md) explains.

## You lose the recovery key

Unlock Sage and choose **Make a new recovery key** in Settings > Security. Do this as soon as you notice the key is lost.

With a password set, Sage asks for that password, even when you unlocked with Touch ID. With no password, it asks for a fresh Touch ID prompt. If you forgot the password too, Touch ID still opens the journal, but you cannot make a new key.

If you have no password, or forgot it, and Touch ID cannot read the Keychain copy, the journal cannot be opened.

## Moving your journal to another Mac

1. Make sure you can open the journal without Touch ID, because its copy of the key never leaves this Mac. You need your password or a recovery key when encryption is on.
2. Quit Sage on both Macs.
3. Copy the whole folder `~/Library/Application Support/com.wasimxyz.sage` to the same place on the new Mac. Don’t copy only `app.db`: without the hidden file beside it, Sage can delete your chats, as [Memories](../agent/memories.md#the-saved-mode) explains.
4. Install the same version of Sage or a newer one, and open it.
5. Unlock with your password, or with **Use recovery key**. [Touch ID cannot read the key](#touch-id-cannot-read-the-key) explains what happens to Touch ID.
6. Download the models again. They are in `~/.ollama/models`, not in the folder you copied. The chat model is in Settings > Models, and the embedding model is in Settings > Dream.

## The stored key material is missing or damaged

If the `enc.kdf` or `enc.wrapped_key` rows are missing or damaged, your correct password still passes the password check, but opening the data key fails. Sage stays locked, and the lock screen says what to try:

- With a recovery key: “Could not read the journal key. Use your recovery key.” It is stored in separate rows, so it may still open the journal.
- With Touch ID on: “Could not read the journal key. Use Touch ID, or restore your journal from a backup.” The Keychain copy may still open the journal, and then changing your password in Settings > Security stores the key again.
- With neither: “Could not read the journal key. Restore your journal from a backup.”

The last message also shows when an encrypted journal has no password, no Touch ID, and no recovery key left in its settings. If only the `lock.password_hash` row is missing or is not a hash, your password still opens the journal, and Sage writes the row again.

With no key slot left, the Keychain copy is the last one of the key. If Sage then quits while it turns encryption on or off, the next launch keeps that copy, and Touch ID finishes the work.

To restore, quit Sage and put back the whole data folder, `~/Library/Application Support/com.wasimxyz.sage`, from a backup such as Time Machine. Keep a copy of the damaged folder until the old entries open.

If you have no backup, the only fix is editing the database file by hand. Sage has no reset flow for this case: [wasimxyz/sage#55](https://github.com/wasimxyz/sage/issues/55) proposed one and was closed as not planned.

## Touch ID cannot read the key

If the Keychain copy is missing or unreadable, or holds a key that does not open the journal, Touch ID unlock answers “Could not read the journal key. Use your password.” If the key stored under your password is missing too, it points to the recovery key or a backup instead.

Your password still unlocks everything, and Sage stores the copy again if it is missing. Turning Touch ID off and on again stores a fresh copy.

With no password set, the answer is “Could not read the journal key. Use your recovery key.”

A new Mac ends up here too, because a copy in the data protection keychain never leaves the Mac it was made on, as [The Touch ID Keychain mirror](keychain.md#the-copy-stays-on-this-mac) explains. With a password, unlock with it once, and Touch ID works again.

With no password, choose **Use recovery key**, and Sage puts the data key back in the Keychain and asks you to make a new recovery key. Settings > Security reminds people with no password of this before they move.

If Sage cannot store that copy, the journal still opens and Sage warns you. Touch ID will not work next time, so unlock with the recovery key again to retry.

## Sage quits before you save the new recovery key

Sage sets `enc.recovery_rotate` when you unlock with the recovery key. If you quit before you save a new one, the old key still works. Sage asks again on each unlock until you save a new key.

## You open the journal in an older Sage

Sage 0.6.9 and older do not open a journal that this version has opened. They quit at launch, because the journal has a migration they do not know. Open the journal in this version or newer.

## Sage quits while turning encryption on

Sage sets `enc.rewrite_pending` before it walks the rows. If it quits during that walk, some fields may be encrypted and others still plaintext, and reads handle that mix. The next launch waits for unlock, encrypts the rest, and rebuilds the file, so you do not need to turn encryption on again.

## Sage quits while turning encryption off

Sage sets `enc.disable_pending` and `enc.rewrite_pending` before it decrypts rows. After the next unlock, Sage finishes decrypting and removes the setup rows.

If Sage 0.6.9 or older was turning encryption off when it quit, a newer Sage keeps encryption on and encrypts the rows again. Turn encryption off once more in Settings > Security.

Sage 0.6.5 and older stored nothing to check a Touch ID key with. If one of them quit after it decrypted the last field, Touch ID does not open the journal:

- With a password set, it answers “Could not read the journal key. Use your password.”
- With no password, it points to the recovery key.

Unlock that way once, and Touch ID works again.

A field that looks like ciphertext but fails its authentication tag stops the walk. Sage keeps the key and encrypts every row again, the damaged text as it is, so everything else still opens.

Sage then says “Encryption is still on. Part of your journal is damaged, so Sage could not decrypt all of it.”

The damaged field shows its `sage:v1:` text. Restore it from a backup before you turn encryption off again, because the next walk finishes, and Sage deletes the key.

## Encryption is on but a field is plaintext

At launch, with encryption on and no disable pending, Sage scans the protected fields. If it finds plaintext, or if a journal that an older Sage encrypted has not had its ciphertext check, Sage sets `enc.rewrite_pending`.

After unlock, the rewrite checks each prefixed field and encrypts any plaintext, even plaintext that starts with `sage:v1:`. Journal commands, export, and Chat wait until the rewrite and the file rebuild finish.

## Old plaintext in the file

Overwriting a row does not erase its old bytes by itself, so Sage rebuilds the file after each rewrite. If that rebuild is unfinished, the next launch retries it. [Encryption at rest](encryption.md#scrubbing-old-bytes) explains the rebuild and the copies Sage cannot reach.
