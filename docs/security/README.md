# Security at a glance

This page explains what Sage protects, what it leaves readable on purpose, and where each protection lives in the code. Read it first, then the linked pages for each part.

Sage stores the journal, chats, and memories in one SQLite file named `app.db` on your Mac. Chat and Dream call Ollama’s local `/api` routes, which do not keep a copy of that data.

Sage skips models Ollama marks as cloud-hosted, and the Chat agent refuses one even if a request names it. Sage runs its own Ollama server. It listens on `127.0.0.1` only, so other computers cannot reach it.

Any program on this Mac can reach it, and the server does not check the lock. [The app lock](lock.md#local-ai-and-the-lock) covers the details.

Sage and packaged Chat send text only to the Ollama server that Sage started. If another program holds the port, they send it nothing, and Sage says local AI is not running. [Checking who holds the port](../architecture.md#checking-who-holds-the-port) explains how.

Two protections guard `app.db`:

- **The lock**: when it is on, Sage asks for your password or Touch ID at launch and after sleep or idle time. See [The app lock](lock.md).
- **Encryption**: entry text, chats, memories, and Chat instructions stay unreadable in the file until you unlock. See [Encryption at rest](encryption.md).

Both use the same password or Touch ID. You can also turn on encryption with Touch ID alone and no password. Sage then makes a recovery key that you save once, as the backup if the Keychain copy of the key is lost; see [Recovery](recovery.md).

## The microphone

Dictation is the only part of Sage that listens. It captures sound only while a session runs, keeps it in memory, and zeroes its own copies when it is done.

Sound and transcript text are never written to a file, logged, or sent to the web view, and the speech engine runs on this Mac. [Audio is never saved](../dictation.md#audio-is-never-saved) covers the details.

## What leaves this Mac

Sage makes few connections outside this Mac, and none of them carry your entries, chats, memories, or sound:

- **The update feed**: Sage fetches `native-update.json` from GitHub Releases when it starts, or when you first unlock it, and when you choose **Check for updates**. When you install an update, it downloads the update ZIP. [Releasing Sage](../release.md#how-installed-copies-update) has the steps.
- **Ollama model downloads**: the bundled Ollama pulls model files from Ollama’s registry when you press **Download** in Settings > Models. Setup starts downloading the two models Sage needs by itself, and goes on with an unfinished one after a restart. The request names the model.
- **The speech model**: pressing **Download** in Settings > Dictation, or dictating without the model, makes macOS download its English speech model. macOS does this, not Sage, and no sound goes with it.

Chat, Dream, search, and Tidy call the Ollama server on this Mac. Clicking a model name in Settings > Models opens its canirun.ai page in your browser, and that visit is your browser’s.

## What someone with the file can see

With encryption on, a person who copies the database file cannot read your entries or chats. They can still see:

- **Dates, word counts, chat times, and chat settings**: these stay readable so the sidebar, chat search by time, and chat resume stay fast.
- **Embedding and summary vectors**: these stay readable so search by meaning keeps working.
- **Settings**: such as the lock’s, the models you picked, and setup progress. None of them holds what you wrote.
- **Old copies**: a copy made before encryption, such as an APFS snapshot or a Time Machine backup, can still hold old text. [Encryption at rest](encryption.md#scrubbing-old-bytes) covers what Sage removes from the live file.

[What stays readable](encryption.md#what-stays-readable) has the full list, by table and column.

## Safari’s Web Inspector

Safari’s Develop menu can attach to an inspectable web view and run script in the page. That script can call any bridge command the page can, such as `journal.readFile` and `journal.export`. Packaged Sage and Sage Local are not inspectable, so the Develop menu does not list them.

Only Debug builds, such as `make dev`, are inspectable, so you can debug the frontend in Safari. Inspection there is out of scope, because an inspector has the same power as the dev window itself. `src/runner.zig` picks the setting from the build mode, and `-Dwebview-inspect=true` or `false` overrides it.

## Where each part lives

- `src/lock.zig`: the password check, the wrong-guess wait, the Touch ID flag, and removing the password
- `src/session_lock.zig`: locking on sleep, on the screen saver, and after idle time
- `src/touchid.zig`: the Touch ID prompt, through Apple’s LocalAuthentication framework
- `src/vault.zig`: the data key, its password and recovery key slots, and field encryption
- `src/keychain.zig`: the Keychain copy of the data key for Touch ID
- `src/ollama_server.zig`: starts, restarts, and stops the bundled Ollama server, sets its environment, and checks that it holds the port
- `src/dictation.zig`: the dictation sessions, the audio ring that is zeroed after use, and the window events that carry text
- `src/microphone.zig`: the microphone permission, through `AVCaptureDevice`
- `src/speech_apple.zig` and `src/speech/SageSpeech.swift`: load and run Apple’s on-device speech engine
- `src/journal.zig`: encrypts on write and decrypts on read
- `src/export.zig`: writes an export only to the folder you picked
- `src/agent_server.zig`: the Unix socket server that lets the Chat agent search and read the journal
- `src/launch.zig`: decides which builds follow the variables `make dev` and `make eval` set to make Sage trust more
- `src/chat_relay.zig`: sends the Chat screen’s requests to the packaged Chat server, so the web view never connects to its port
- `src/eve_sidecar.zig`: starts the packaged Chat agent and checks that it holds the Chat port before the token goes there. With encryption on, it also gives the agent a separate key for its session files.
- `agent/packages/world-encrypted-local/`: encrypts packaged Chat’s session files with that key
- `agent/agent/lib/workflow-guard.ts`: puts the agent-server token on eve’s `/.well-known/workflow/` routes
- `agent/agent/lib/local-ai.ts`: keeps packaged Chat’s prompts to the Ollama server that Sage started
- `agent/agent/lib/parent-watch.ts`: stops packaged Chat when Sage is gone, so the token and world key don’t stay in its memory
- `agent/agent/lib/bearer.ts`: the constant-time token compare and the `fetch` wrapper that adds the token
- `src/main.zig`: the bridge commands that tie the parts together
- `security-tests/`: tests for the token, origin, packaging, and microphone rules

`app.db` is the only SQLite file Sage opens. Packaged Chat session files live under `eve/` in the app data directory, and window size and position live in the Native SDK’s `windows.zon`.

The bridge rejects journal bodies over 1 MiB and single Chat events over 128 KiB.

## The rest of the security docs

- [The app lock](lock.md): the password, Touch ID, wrong guesses, and automatic locking
- [Encryption at rest](encryption.md): the data key, the key slots, the field format, and Chat workflow files
- [The Touch ID Keychain mirror](keychain.md): how Touch ID opens the data key without your password, and what protects that copy
- [Recovery](recovery.md): the recovery key and what to do when something breaks
- [Local agent server](agent-server.md): how Chat tools read the journal and how the Chat port checks the token
- [Testing the lock and encryption](testing.md): the unit suite, the security tests, and the automation server

[Models](../models.md#how-recommendations-work) explains the model grades in Settings, which come from a file in the app and never contact canirun.ai.
