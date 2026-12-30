# Common changes

This page lists the steps for changes that touch several files: a bridge command, an encrypted field, a setting, and an upgrade of Ollama or eve. The `AGENTS.md` file in each folder holds the rules behind the steps, so read the one for the code you change.

## Add a bridge command

A bridge command is how the page calls the Zig core, as [Architecture](architecture.md#the-bridge) explains.

1. Add the command to `bridge.commands` in `app.json`, with the same `origins` as the others. Add its name to `command_names` in `src/main.zig`, at the same place in the list.
2. Write the handler in `src/main.zig` and register it in `handlers`. A command that answers later, from a worker thread, goes in `async_handlers` instead, and `async_handler_count` goes up by one.
3. Check the lock first in the handler, unless the command must answer while Sage is locked. A command that touches journal data calls `requireReady`, and any other calls `requireUnlocked`. `requireReady` checks the lock too, and also refuses while Sage rewrites the journal for encryption.
4. Read and write the database through `Store` in `src/journal.zig`, on the event loop thread. [Threads](architecture.md#threads) says what runs where. One query returns at most 8,192 rows.
5. Add a typed wrapper in `frontend/src/bridge.ts`.
6. Add a Zig test that the command is registered and refuses while locked. The test “the model settings commands are registered and refuse while locked” in `src/main.zig` is one to copy.
7. Add the command to the “Bridge commands” section of the feature’s page. If it answers while Sage is locked, add it to [What a locked Sage refuses](security/lock.md#what-a-locked-sage-refuses) too.
8. If the screenshots or the smoke test call it, add it to `allowedBridgeCommands` in `agent/scripts/screenshots.ts` or `agent/scripts/smoke-local.ts`.

A Zig test compares the two lists of names, in order. A missing handler stops the build, because the handler lists have a fixed length. No check in the repo finds a handler that forgets the lock, so your own test from step 6 has to.

## Add an encrypted field

Every column that holds a person’s words is encrypted when encryption is on. [How each field is encrypted](security/encryption.md#how-each-field-is-encrypted) explains the format.

1. Write the migration, `src/schema/NNNN_short_name.sql`, with the next number. Add its line to the `migrations` array in `src/journal.zig`.
2. Run `make test-zig`. The build writes `src/schema/migrations.lock.json`, which you commit with the migration.
3. Give the field a label that names its table and column, next to the others in `src/vault.zig`.
4. Read and write the field through `encryptForStorage` and `decryptFromStorage` in `src/journal.zig`.
5. Add the field to three places in `src/journal.zig`:
   - `setRowsEncrypted` rewrites it when encryption turns on or off.
   - `hasPlaintextProtectedFields` finds one that was left unencrypted.
   - `encrypted_kinds` lets Sage check a key, and whether encryption is on.
6. Clear a new table in Delete all data and in each other delete it belongs to, as [Deleting data](agent/storage.md#deleting-data) lists.
7. Add two tests in `src/journal.zig`: an upgrade from the version before, with `upgradedStoreFrom`, and a row for the field in `insertEveryKindOfField`.
8. Add the field to [What is encrypted](security/encryption.md#what-is-encrypted) and to the tables in [Chat storage](agent/storage.md#the-tables) or the feature’s page. A column that stays readable goes under [What stays readable](security/encryption.md#what-stays-readable) instead.

A migration runs before you unlock, when Sage has no key. So it can’t read encrypted text or fill an encrypted column. Fill the column after an unlock instead, as [Your old facts and events](agent/memories.md#your-old-facts-and-events) does.

## Add a setting

Settings are rows in the `app_setting` table: a key and a text value. A new one needs no migration, and a missing row means the default.

1. Choose a key such as `tidy.model`, and give the core the default and a check for bad values. `src/model_settings.zig` shows how.
2. Give the page a way to read and save it. Model choices go through `settings.models` and `settings.saveModels`. Other settings have commands of their own, such as `lock.setIdleTimeout`, so follow [Add a bridge command](#add-a-bridge-command).
3. Add the control to one of the `frontend/src/components/settings-*.tsx` files. A new section of Settings also changes `settingsTabs` in `frontend/src/lib/route.ts` and the list in `settings-dialog.tsx`.
4. Add a Zig test that the setting saves, survives a relaunch, and refuses a bad value. The test “settings.saveModels saves a choice the next job uses, and it survives a relaunch” in `src/main.zig` is one to copy.
5. Add the key to [What stays readable](security/encryption.md#what-stays-readable), and the control to the feature’s page.

`app_setting` is never encrypted, and Delete all data keeps it. So never put a person’s own words in it. The extra Chat instructions have an encrypted table of their own for that reason.

## Upgrade Ollama

The packaged app carries a pinned Ollama. `scripts/fetch-ollama.sh` holds its version and the SHA-256 values for the download and its LICENSE. To move to a new version:

1. Open the [Ollama releases page](https://github.com/ollama/ollama/releases) and find the new release. Take the SHA-256 of `ollama-darwin.tgz` from that release’s `sha256sum.txt`, and the SHA-256 of `LICENSE` at its tag.
2. Change `OLLAMA_VERSION`, `expected_sha`, and `license_sha` in `scripts/fetch-ollama.sh`.
3. Change the version in [Scripts](../scripts/README.md#packaging), and the version and sizes under [How installed copies update](release.md#how-installed-copies-update).
4. Quit Sage Local, then run `make smoke-local`. It builds Sage Local and checks that the app’s own Ollama starts and answers with the version `scripts/fetch-ollama.sh` pins.
5. If the build stops with “is a program Sage does not know how to sign”, add that program to `scripts/sign-app.sh` and run `make smoke-local` again.
6. Check that `lipo -archs "zig-out/local/Sage Local.app/Contents/Resources/ollama/ollama"` still says `arm64`.
7. Send the change as a small PR of its own.

## Upgrade eve

eve runs a saved session only on the exact version that started it. So every eve upgrade, a patch release too, ends every saved Chat session, and [Recovering a session that ended](agent/storage.md#recovering-a-session-that-ended) covers what a chat does next.

1. Read the changes in eve’s own docs. After the install, `agent/node_modules/eve/docs/` matches your version.
2. Change `eve`, `ai`, and `@ai-sdk/provider-utils` together in `agent/package.json` and `frontend/package.json`, the `overrides` included.
3. eve keeps its sessions through two packages, `@workflow/world` and `@workflow/world-local`, and Sage wraps them to encrypt the files. Set both in `agent/packages/world-encrypted-local/package.json` to the exact versions `agent/package.json` uses. npm doesn’t apply overrides to that package.
4. Run `npm --prefix agent install` and `npm --prefix frontend install` to update both lockfiles.
5. Add a migration like `src/schema/0030_end_eve_sessions.sql`. It queues each saved session id in `chat_session_end`, so Sage can end it, then clears it.
6. Search the whole repo for renamed eve APIs, `scripts/` and `security-tests/` included.
7. Run `make check`, `make test`, and `make smoke-local CHAT=1`.
8. Try a chat from before the upgrade in Sage Local, because `make dev` ends its sessions whenever it stops. Send a message before you upgrade, build Sage Local again, and send another in the same chat.
9. Search for the old version number in the docs and the `AGENTS.md` files.

Keep `defaultTools: false` and `eve build --skip-sandbox-prewarm`, because Sage has no sandbox. [Tools](agent/eve-app.md#tools) explains it.
