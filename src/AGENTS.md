# Zig core

Read `docs/architecture.md` first, then the docs page for the feature you are changing. The lock, the vault, the Keychain mirror, and the agent server are covered in `docs/security/`.

## Toolchain

- Sage pins Native SDK 0.11.1 in `.native-sdk-version` and Zig 0.16. It has a Zig core and an ejected `build.zig`, so never run `native eject`.
- `build.zig` and `src/runner.zig` are copies of the SDK's templates. When you bump the SDK, diff `src/tooling/templates.zig` between the two versions and copy what changed. A new `AppInfo` field that the template sets keeps its default here until you do.
- `src/update_sheet.zig` replaces a private method of the SDK's macOS host to fix the update sheet. Its tests read the pinned SDK's `appkit_host.m`.
  - When you bump the SDK, check whether the new SDK fixed the sheet (vercel-labs/native#952) or added an update API (vercel-labs/native#936).
  - If it did, remove the file, its import, `install()` call, and `test {}` entry in `src/main.zig`, and its paragraph in `docs/release.md`.
  - `addSdkHostSource` and its two calls in `build.zig` stay while `src/quit_save.zig` reads the host source.
- `src/quit_save.zig` adds `applicationShouldTerminate:` to the host's app delegate and replaces `windowShouldClose:` in its window delegate, so a quit waits for the page to save. Its tests read the pinned SDK's `appkit_host.m` too.
  - When you bump the SDK, check whether the host got its own hook for a quit or a window close. If it did, use that and remove the hooks.
- The `native-sdk` skill and native-sdk.dev describe newer releases, where apps have TypeScript cores. For the pinned SDK, read the CLI's own guides: `native skills get zig`, `native skills get core --full` (bridge, web view, security, packaging), and `native skills get automation`.
- Build with `make build`. A bare `native build` builds ReleaseFast, and `-Dautomation=true` overwrites `zig-out/bin/Sage`.
- Sage Local is `-Dlocal=true`, which Zig reads as `build_options.local`. It changes the app id, the display name, the Ollama and Chat ports, and the update feed. `make test` compiles only `local=false`, so keep each local branch in a pure function that takes `local`, and test both values.

## Bridge commands

A new command changes all of these together. `docs/common-changes.md` has the steps in order.

- `bridge.commands` in `app.json` and `command_names` in `src/main.zig`, in the same order. A test checks the order.
- A handler in `handlers` or `async_handlers`, and `async_handler_count` for an async one.
- `requireUnlocked` in the handler, unless the command must answer while Sage is locked. Check that the list of commands that answer while locked, in `docs/security/lock.md`, still holds.
- A typed wrapper in `frontend/src/bridge.ts`.
- The "Bridge commands" section of the feature's docs page.
- `allowedBridgeCommands` in `agent/scripts/screenshots.ts` or `agent/scripts/smoke-local.ts`, if one of them calls it.

A removed command gets a test that says it is gone.

## Rules

- Only the window event-loop thread touches SQLite. That thread never loads the speech library.
- Each `db.exec` runs as its own transaction, up to `relational_store.max_exec_statements` statements. The Native SDK denies `BEGIN`, savepoints, `ATTACH`, and TEMP tables.
- A new Zig file joins the `test {}` block in `src/main.zig`. A file built as its own module needs its own `b.addTest` in `build.zig`, or its tests never run.
- The app tests run in several processes at once, one per CPU up to 8. `src/test_runner.zig` gives each process every nth test from `SAGE_TEST_SHARD`. Pass `-Dtest-shards=1` to `native test`, or `NATIVE_TEST_FLAGS=-Dtest-shards=1` to `make test-zig`, for one process.
- Because other tests run at the same time, a test never uses a fixed Keychain name, port, or path. The test rig takes its app id, which names its Keychain item, from `testRigAppId`.
- `src/test_runner.zig` is a copy of Zig 0.16's default test runner. Copy it again when you bump Zig.
- A new slot wrap or password hash uses `vault.kdf_params`. It is OWASP's settings, except in a test build, where it is the cheapest settings so the tests stay fast.
  - Opening a slot or checking a password uses the settings stored with it, never `kdf_params`.
  - `security-tests/argon2-shipping-settings.test.ts` checks that only `vault.zig` names `owasp_2id` or the test settings, and it lists each Argon2 call outside the tests. A new call fails it until you add the call there.
- Memory (topics and About you) is off in release builds. When you touch journal, Dream, chat, or memory code, also run `SAGE_MEMORY=true make test`.
- Automation-only commands and env vars sit behind `build_options.automation`, with a test that a shipping build ignores them.
- `NATIVE_SDK_MODE` is read only in `src/launch.zig`. Code that trusts more in `make dev` or `make eval` asks `launch_mode`, never the environment, because any program can set a variable for the installed Sage.
- Background work stops when Sage locks. Every child process stops on quit, Ctrl-C, and crash, and frees its port.
- Window code must not assume Sage is the active app. After an inactive launch, `keyWindow` is nil.
- `frontend/src/lib/chat/chat-relay.ts` copies the Native SDK's `max_message_bytes`. A test in `src/chat_relay.zig` fails when an SDK bump changes it.
- The frontend copies some Zig values. When you change one, also change its copy:
  - in `frontend/src/lib/`: `lock-errors.ts`, `recovery-key.ts`, `idle-timeout.ts`, `onboarding.ts`, `topic-edits.ts`, `models.ts`, and `chat/model-prefs.ts`
  - `frontend/src/components/setup/use-setup-models.ts`
- `agent/agent/instructions.md` is compiled into the app, which shows it in Settings.
- `security-tests/` greps `eve_sidecar.zig`, `chat_relay.zig`, `main.zig`, `vault.zig`, `lock.zig`, `session_lock.zig`, the `ollama*.zig` files, `dictation.zig`, `export.zig`, `display_awake.zig`, `microphone.zig`, `runner.zig`, `speech_apple.zig`, and `speech/SageSpeech.swift`. The launch environment check reads every Zig file in `src/` except `launch.zig`, and the Argon2 check reads every one plus `build.zig`. So run them after you edit any Zig file.
- Before you change `speech_apple.zig`, read `src/speech/AGENTS.md`. Before you add a migration, read `src/schema/AGENTS.md`.

## Ollama

`src/ollama_server.zig` starts, restarts, and stops the pinned server, whose version and SHA-256 values live in `scripts/fetch-ollama.sh`. Only a development build, as `src/launch.zig` defines it, reads `SAGE_OLLAMA_PATH`.

Every call in `src/ollama.zig` connects through `connectLocal`, which refuses a port that Sage's own server does not hold. The server gets an allowlisted environment, and Sage skips models with `remote_host` or `remote_model`.

## Running the app

- View > Toggle Web Inspector does nothing on macOS. Use Safari's Develop menu.
- Only Debug builds, such as `make dev`, are inspectable. Pass `-Dwebview-inspect=true` to inspect another build.
- Agents can't click, focus the window, or answer Touch ID in the native app. Ask the user.

## Docs

- Ollama: https://docs.ollama.com/llms.txt. Fetch it on any Ollama change. `src/ollama.zig` calls `/api/generate`, `/api/embed`, `/api/tags`, `/api/show`, `/api/ps`, `/api/pull`, and `/api/delete`.
- Native SDK: https://native-sdk.dev/llms.txt. It describes the newest release, not 0.11.1.

## Skills

- `native-sdk` (vercel-labs/native): what the Native SDK is, `app.json`, bridge commands, and packaging. Then read the CLI guides above.
