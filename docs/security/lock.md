# The app lock

This page explains how the optional lock works: where the password lives, how Touch ID fits in, when Sage locks by itself, and what Sage refuses while locked. The code is `src/lock.zig` and `src/session_lock.zig`.

The lock is off by default. Settings > Security shows “Lock is on” or “Lock is off”, depending on whether a password or Touch ID is set. Once the lock is on, Sage asks for your password or Touch ID at every launch, and once Touch ID is on, the password is optional.

With encryption off, the lock only keeps people out of the running app. Anyone with a copy of `app.db` can still read it, as [Encryption at rest](encryption.md) explains. If you skip setup and encryption stays off, Sage reminds you up to 3 times on later launches, as [First-launch setup](../onboarding.md#reminders) explains.

## The password hash

Sage never stores your password. It stores an Argon2id hash in the `app_setting` table under `lock.password_hash`. Argon2id is slow on purpose, so guessing passwords is expensive, and the stored string carries its own salt and settings.

The hash only checks a typed password. It never encrypts anything, and [Encryption at rest](encryption.md#why-the-lock-hash-does-not-wrap-the-key) explains why that matters.

Passwords must be at least 8 characters. The password also protects the journal key, so a four-digit PIN would leave a copied `app.db` open to a short offline guess. An older password shorter than 8 characters still unlocks, and only setting a new short one is refused.

Changing the password needs the current one, so a person at your unlocked Mac cannot change it to lock you out.

## Wrong guesses

The first five wrong guesses get an answer straight away. From the sixth on, each guess waits five seconds, and a guess during that wait is refused without checking it. The wait stays at five seconds, so a person who mistypes their own password can try again soon.

The count and the wait live in `app_setting`, so quitting Sage does not clear them. On the next launch, a stored wait longer than five seconds is cut to five, so a clock that moved backwards cannot stretch it. The lock screen reads the time left from the status, so reloading the window keeps Unlock off for the seconds that remain.

A correct password, a right recovery key, or a completed Touch ID prompt resets the count. The recovery key shares this count and this wait, so switching between the password and the recovery key gives no extra tries. Text that is not shaped like a recovery key counts as a typo, not a guess.

## Removing the password

With Touch ID on, **Remove password** in Settings > Security leaves Touch ID as the only way in. It needs your current password, and Sage refuses it when Touch ID is off, because no way in would be left. Sage deletes the password hash and keeps the Touch ID flag.

With encryption on, Sage first makes a new recovery key, as [Encryption at rest](encryption.md#removing-your-password) explains. Right after an unlock with the recovery key, Sage does not ask for the current password, as [Encryption at rest](encryption.md#unlocking-with-the-recovery-key) explains.

## When Sage locks

Whether Sage is unlocked lives only in memory, so quitting Sage always locks it.

A running Sage also locks when any of these happen:

- The Mac sleeps, the display sleeps, or the screen saver starts. With the lock off, these still stop dictation.
- You choose **Sage > Lock**. If the lock is off, Sage asks you to turn it on in Settings > Security. An encrypted journal locks even when its password and Touch ID rows went missing.
- You stop using Sage for the idle time set in Settings > Security: Never, 1, 5, 15, or 30 minutes. The default is 5 minutes.

Idle time counts from the last keyboard, mouse, scroll, or gesture input Sage receives. Time spent in another app counts as idle. Idle time does not run while the microphone is on, as [Dictation and the lock](#dictation-and-the-lock) explains.

A lock also drops the decrypted topic names and the chunks of an entry save or a chat save that has not finished, which the core holds as plain text. Sage zeroes those chunks. A save that a lock cuts short is not written, and the next save starts again from its first chunk.

## Saving before a lock

A locked Sage refuses every save, so a running Sage saves the open entry before it locks:

1. The core sends the page `lock:pending`.
2. The page saves the open entry, with its title and the words typed since the last save.
3. The page answers with `lock.saved`.
4. The core locks and sends `lock:changed`.

The core waits up to one second for that answer and then locks without it. So a page that has crashed or cannot answer delays the lock by a second at most. The clock starts before `lock:pending` goes out, and with no clock Sage locks at once.

If the save fails, Sage still locks, and the words typed since the last save are lost.

The Mac going to sleep is the exception. It could be asleep before the page answers, with the journal still unlocked, so Sage locks at once and the words typed since the last save are lost. If Sage is already waiting for the page, that ends the wait.

`lock.saved` only ends a wait the core started. At any other time it changes nothing, locked or not, so the page cannot lock Sage with it.

A quit saves the open entry the same way, as [Saving before a quit](../journal.md#saving-before-a-quit) explains.

## Touch ID

Touch ID uses Apple’s LocalAuthentication framework, the same system prompt other Mac apps use. `lock.status` reports what this Mac can do:

- `touchIdBiometrics`: Touch ID works right now.
- `touchIdHardware`: the Mac has a sensor with a finger enrolled, even if macOS can’t use it at the moment, as with a closed lid over an external display.
- `touchIdAvailable`: macOS can show the prompt, with Touch ID or the Mac login password.

When Touch ID can’t be used, the prompt falls back to the Mac login password, so a Touch ID lock still opens.

The `lock.touch_id` row in `app_setting` records whether you turned it on. With encryption on, Touch ID also needs the data key, which lives in the Keychain, as [The Touch ID Keychain mirror](keychain.md) explains.

Turning Touch ID on adds a way to unlock Sage, so with a password set it needs that password. Sage checks it before it writes the Keychain copy or the row. With no password, turning Touch ID on needs no proof.

Right after an unlock with the recovery key, turning Touch ID on does not ask for the password either, as [Encryption at rest](encryption.md#unlocking-with-the-recovery-key) explains.

Turning Touch ID off weakens the lock, so it needs proof. With a password set, the proof is the password. With Touch ID as the only way in, it is a fresh system prompt that names the action, separate from the unlock you finished.

A wrong password or a cancelled prompt changes nothing. The check runs in the Zig handlers in `src/main.zig`, so Settings is not the only gate. Setting a first password on an encrypted journal that has none also needs a fresh prompt, because it adds a way to open the file without the Keychain.

## What a locked Sage refuses

A locked Sage refuses every bridge command in `src/main.zig` except these:

- `lock.status`, which the lock screen reads
- `lock.unlock`, `lock.unlockTouchId`, and `lock.unlockRecoveryKey`
- `lock.saved` and `quit.saved`, which only end a wait the core started
- `dictation.stop` and `chat.requestCancel`, which only stop something
- `encryption.scrub`, when only the file rebuild is left. It refuses while there are rows to encrypt or decrypt.
- `window.drag` and `window.alignTitlebar`, which only move the window and its buttons

A refused command returns no data. Most fail with the error name `Locked`, and these answer “Sage is locked.” instead:

- `embeddings.status`, `embeddings.generate`, `dream.start`, and `journal.tidy`
- `ollama.models`, `ollama.modelInfo`, `ollama.start`, `ollama.delete`, and `ollama.setupStatus`
- `lock.disable` and `lock.setTouchId`

While encryption is on, you cannot turn the lock off or remove the last way to unlock. Encryption needs a password or Touch ID to open the data key, so clearing both would strand your entries. Settings explains this when you click **Turn off**, and the backend refuses with `EncryptionEnabled` or `LastUnlockMethod`.

## Local AI and the lock

Sage starts its Ollama server at launch, before you unlock, and the lock does not stop it. The server listens on `127.0.0.1` only, so other computers cannot reach it.

Any program on this Mac can reach it while Sage runs, because the server does not check the lock. The Ollama commands in Sage still refuse while the lock is on, as the list above says.

When Sage locks, it clears what local AI holds:

- It stops a running Dream, and cuts off a call to the summary model that is still going.
- It drops the decrypted topic names it keeps for matching.
- It asks the server to unload every model it has loaded, so no model keeps the last prompt in memory.

An embedding step that a Dream or a search had already started finishes its batches and unloads its model after each one. Sage drops the vectors.

Unlocking clears this, so the next request loads its model as usual. A download keeps running while the lock is on.

A Tidy request that finishes after the lock turns on answers “Sage is locked.” and Sage drops the cleaned text.

Sage restarts a crashed server from its status checks, and those checks run only while Sage is unlocked. A server that crashes while the lock is on stays down until you unlock.

## Chat and the lock

A packaged Sage does not start its Chat server while the lock is on, with or without encryption. The lock screen never loads Chat, and unlocking with the password or Touch ID starts the server. With encryption on, unlocking is also when the world key reaches the server, as [The eve app](../agent/eve-app.md#how-chat-starts-in-a-packaged-app) explains.

A session lock stops the replies that are still coming in, stops packaged Chat, and clears the world key from the Node.js process. Unlocking starts Chat again. In `make dev`, Sage cannot stop the separate `eve dev` process, but Sage’s agent server refuses its requests while locked.

## Updates and the lock

A Sage that starts locked checks for updates only after the first unlock, with the password, Touch ID, or the recovery key. Otherwise “A new version of Sage is available” would open under the Touch ID prompt. A Sage with no lock checks at launch.

The Native SDK host never runs this check itself. `checksForUpdatesAtLaunch` in `src/runner.zig` decides whether Sage checks, and `checkForUpdatesOnceUnlocked` in `src/main.zig` runs it once per launch. Later locks and unlocks don’t check again, and **Check for updates** works while locked.

## Dictation and the lock

Dictation ends whenever Sage locks, with the reason `locked`. That covers the lock turning on, the idle lock, **Sage > Lock**, the Mac or display sleeping, and the screen saver starting. Sleep, the display, and the screen saver end it even when the lock is off, because they run the same code.

**Sage > Lock** with the lock off ends dictation first and then asks you to turn the lock on. The core sends `dictation:stopped` before `lock:pending` and `lock:changed`, drops any words it had not sent, and sends no dictation events while Sage is locked. `dictation.stop` still answers while locked, so a stop that arrives late does no harm.

The idle clock waits only while the microphone is capturing, not from the moment you press the mic. The idle check runs every 15 seconds, and each pass while the mic is on counts as activity. When the session ends, the full idle time counts again from that moment.

The first time you dictate, macOS shows a permission prompt and may wait forever for an answer. Until you answer it, Sage can still idle-lock, and the lock then ends the session.

While the mic is on, Sage also keeps the display from sleeping, as [The display stays awake](../dictation.md#the-display-stays-awake) explains. So a mic left on keeps Sage unlocked and writing whatever it hears into the entry or the message box.

If you walk away, neither the idle lock nor display sleep fires, though a closed lid and the screen saver still lock Sage. Press ⌘D or Esc before you leave your desk.

## Bridge commands

While Sage is locked, `lock.setIdleTimeout`, `lock.setPassword`, and `lock.removePassword` fail with `Locked`. `lock.disable` and `lock.setTouchId` answer “Sage is locked.” The other five still answer.

- `lock.status`: whether the lock and encryption are on, which ways to unlock are set, and whether Sage is unlocked or still securing the journal. It also has the idle time, the milliseconds left of a wrong-guess wait, and the FileVault state.
- `lock.unlock`: unlocks with `{ password }`.
- `lock.unlockTouchId`: shows the Touch ID prompt, and answers when it closes.
- `lock.unlockRecoveryKey`: unlocks an encrypted journal with `{ recoveryKey }`. It answers `touchIdKeyMissing` when the journal opened but Sage could not store the copy Touch ID needs.
- `lock.saved`: the page’s answer to `lock:pending`.
- `lock.setPassword`: sets or changes the password, with `{ current, next }`.
- `lock.removePassword`: leaves Touch ID as the only way in, with `{ password, recoveryKey }`. `recoveryKey` is the new key you typed back. An encrypted journal with no recovery key yet refuses without it, with `RecoveryKeyRequired`.
- `lock.setTouchId`: turns Touch ID on or off, with `{ enabled, password }`.
- `lock.setIdleTimeout`: saves one of the idle times in [When Sage locks](#when-sage-locks), as `{ idleTimeoutMs }`. Any other value fails with `InvalidIdleTimeout`.
- `lock.disable`: turns the lock off, with `{ password }`.

The password, or `current`, is null when no password is set or Sage does not ask for it. [Encryption at rest](encryption.md#bridge-commands) lists the `encryption.*` commands.

## Window events

The core sends three lock events to the web view, each with an empty payload:

- `lock:pending`: a lock is coming, so the page saves the open entry and answers with `lock.saved`. The Mac going to sleep sends none.
- `lock:changed`: Sage locked. The page reads `lock.status` again.
- `lock:unavailable`: something asked for a lock while the lock is off. The page says “Turn on the lock in Settings > Security to use Lock.”
